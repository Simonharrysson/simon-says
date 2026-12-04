import { parseNotesTab, type NotesTab } from "./tab";
import {
  clean,
  toNotesItem,
  itemRangeName,
  boldLine,
  itemSpan,
  INSERT,
  REPLACE,
  ownedSpan,
  isEmptyItem,
  dedupeById,
  tabEnd,
  deleteRuns,
  headerGroup,
  type Group,
  type RenderPlan,
  type FormatPlanOpts,
  type FormatPlanner,
} from "./notes-pure";
export { clean, toNotesItem, itemRangeName, boldLine, itemSpan, DELETE, INSERT, REPLACE, ownedSpan, isEmptyItem, dedupeById, tabEnd, deleteRuns, headerGroup } from "./notes-pure";
export type { ItemSpan, Group, RenderPlan, FormatPlanOpts, FormatPlanner } from "./notes-pure";
import type { OAuth2Client } from "google-auth-library";
import { kindOfSection, type MeetingRow, type NoteItemRow, type NoteSection } from "@/lib/db/types";
import { docsApi, isRevisionConflict, replaceRange, type DocsRequest } from "@/lib/google/docs";
import type { NotesItem } from "@/lib/notes/schema";
import { stripSaidAt } from "@/lib/notes/sources";
import { DONE_WHEN_LABEL } from "@/lib/notes/tasks";
import { isTopicDoc } from "@/lib/notes/topics";

// Notes items in the notes tab: one paragraph per item, one named range `ss-<meetingId>-<itemId>`
// over the item's text. What Task 2 measured on a real Doc decides the rules here:
// - typing at a range's very start or end lands OUTSIDE the range, and Enter inside a range
//   leaves one range spanning two paragraphs. So a human edit is detected on the whole
//   paragraph(s) the range touches, compared with the full line we last rendered;
// - replaceNamedRangeContent touches only its range, so it is safe on unedited items;
// - a stale requiredRevisionId gives 400 "...does not match the latest revision." → 'conflict'.
// The service never writes to an item a human edited (locked) or deleted, and never removes
// text outside its own items. The single "now" item is never locked.


/** The single line we render for an item (what `last_rendered_text` stores). Never contains a newline. */
export function formatItem(
  item: Pick<NotesItem, "section" | "text" | "owner" | "due"> & Partial<Pick<NotesItem, "doneWhen">>,
): string {
  const text = clean(item.text);
  // No moment ("(41:52)") in the Doc: the app shows it, clickable. What is not known is left out.
  const owner = item.owner ? clean(item.owner) : "";
  const due = item.due ? `(${clean(item.due)})` : "";
  const doneWhen = item.doneWhen ? `${DONE_WHEN_LABEL} ${clean(item.doneWhen)}` : "";
  switch (item.section) {
    case "action":
      return `☐ ${owner ? `${owner}: ` : ""}${text}${due ? ` ${due}` : ""}${doneWhen ? ` – ${doneWhen}` : ""}`;
    case "decision":
      return `✓ ${text}`;
    default:
      return text;
  }
}


// ---------------------------------------------------------------------------------------------
// Reading the notes tab

export { parseNotesTab, cellAt } from "./tab";
export type { NotesTab, Paragraph, Table, TableCell } from "./tab";


/** Current text of each rendered item: its whole paragraph(s); null when the range is gone. */
export function currentItems(tab: NotesTab, rows: NoteItemRow[]): Map<string, string | null> {
  return readCurrent(tab, rows).current;
}

/** Ids of rendered items with a human's pending suggestion in their paragraph(s). */
export function suggestedItems(tab: NotesTab, rows: NoteItemRow[]): Set<string> {
  return readCurrent(tab, rows).suggested;
}

function readCurrent(tab: NotesTab, rows: NoteItemRow[]) {
  const current = new Map<string, string | null>();
  const suggested = new Set<string>();
  for (const row of rows) {
    if (!row.range_name || row.deleted_by_human) continue;
    const span = itemSpan(tab, row.range_name);
    current.set(row.id, span ? span.paraText : null);
    if (span?.suggested) suggested.add(row.id);
  }
  return { current, suggested };
}

// The last read per Doc revision, so renderItems builds its indices from exactly the revision it
// writes against without a second documents.get. A revision id identifies the content.
const snapshots = new Map<string, NotesTab>();
const snapshotKey = (docId: string, tabId: string, revisionId: string) => `${docId}\u0000${tabId}\u0000${revisionId}`;

/** documents.get of the notes tab (suggestions inline), remembered so renderItems at that revision needs no second read. */
export async function readNotesTab(auth: OAuth2Client, docId: string, tabId: string): Promise<NotesTab> {
  return fetchTab(auth, docId, tabId);
}

async function fetchTab(auth: OAuth2Client, docId: string, tabId: string): Promise<NotesTab> {
  // Suggestions inline, so a human's pending suggestion is visible (and locks the item).
  const doc = (
    await docsApi(auth).documents.get({
      documentId: docId,
      includeTabsContent: true,
      suggestionsViewMode: "SUGGESTIONS_INLINE",
    })
  ).data;
  const tab = parseNotesTab(doc, tabId);
  snapshots.set(snapshotKey(docId, tabId, tab.revisionId), tab);
  while (snapshots.size > 32) snapshots.delete(snapshots.keys().next().value as string);
  return tab;
}

export async function readItems(
  auth: OAuth2Client,
  docId: string,
  tabId: string,
  rows: NoteItemRow[],
): Promise<{ revisionId: string; current: Map<string, string | null>; suggested: Set<string> }> {
  const tab = await fetchTab(auth, docId, tabId);
  return { revisionId: tab.revisionId, ...readCurrent(tab, rows) };
}

// ---------------------------------------------------------------------------------------------
// Human-edit detection

/**
 * Compare each rendered item's paragraph text with what we last rendered. Different → locked
 * with the human's text (kept verbatim from now on); range gone → deleted_by_human (never
 * re-added). Already-locked items stay locked with their text refreshed. The "now" item is
 * never locked. Rows never rendered (no range yet) and rows missing from `current` are unchanged.
 * An item with a human's pending suggestion (`suggested`, from readItems) is locked too.
 */
export function diffHumanEdits(
  rows: NoteItemRow[],
  current: Map<string, string | null>,
  suggested: Set<string> = new Set(),
): { locked: NotesItem[]; deletedIds: string[]; rows: NoteItemRow[] } {
  const locked: NotesItem[] = [];
  const deletedIds: string[] = [];
  const out: NoteItemRow[] = [];
  for (const row of rows) {
    let next = row;
    const cur = current.get(row.id);
    if (row.deleted_by_human) {
      // stays deleted
    } else if (!row.range_name || row.last_rendered_text == null || cur === undefined) {
      // not rendered yet, or not read: unchanged
    } else if (cur === null) {
      next = { ...row, deleted_by_human: true };
    } else if (row.section === "now") {
      // never locked: always reflects the current topic
    } else if (row.edited_at && row.locked && cur === row.last_rendered_text && !suggested.has(row.id)) {
      // A person's edit in the app (0091), still exactly as written into the Doc: the row is the
      // truth (its owner, due and done stay); locked, so the engine never rewrites it.
    } else if (row.locked || cur !== row.last_rendered_text || suggested.has(row.id)) {
      // A person's line keeps their words, minus the " (41:52)" we appended (0069); the moment stays.
      next = { ...row, locked: true, text: stripSaidAt(cur, row.said_at_ms), owner: null, due: null, done_when: null, due_date: null };
    }
    if (next.deleted_by_human) deletedIds.push(next.id);
    else if (next.locked) locked.push(toNotesItem(next));
    out.push(next);
  }
  return { locked, deletedIds, rows: out };
}

// ---------------------------------------------------------------------------------------------
// Rendering


function sectionAnchor(meeting: MeetingRow, section: NoteSection): string | null {
  const v = (meeting.section_ranges ?? {})[section];
  return typeof v === "string" ? v : null;
}


/**
 * The requests that take the notes tab from `rows` to `desired`, built from `tab` (the revision
 * the write is guarded with), ordered from the highest Doc index to the lowest.
 * - changed unlocked items: replaceNamedRangeContent (only when the range text differs);
 * - new items: one insertText per section after the section's last item (or its anchor), plus
 *   a named range per item;
 * - unlocked items missing from `desired`: their paragraph and range deleted (adjacent ones as
 *   one run);
 * - locked, human-deleted, suggested-on and empty items: never touched, never (re-)added;
 * - the header only when its range still covers exactly the line we last wrote.
 */
export function planRender(
  meeting: MeetingRow,
  tab: NotesTab,
  rows: NoteItemRow[],
  desired: NotesItem[],
  headerText?: string,
): RenderPlan {
  const tabId = meeting.notes_tab_id;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const desiredIds = new Set(desired.map((d) => d.id));
  const groups: Group[] = [];
  const applied = new Set<string>();
  const removed = new Set<string>();
  let header: string | null = null;

  // Removals first, so inserts never anchor on an item deleted in the same batch.
  const lastIndex = tabEnd(tab);
  for (const row of rows) {
    if (desiredIds.has(row.id)) continue;
    const span = ownedSpan(tab, row);
    // Only remove a paragraph that holds nothing but our line.
    if (!span || span.paraText !== row.last_rendered_text) continue;
    removed.add(row.id);
  }
  groups.push(...deleteRuns(tab, rows, removed));

  // Changes and new items.
  const pending = new Map<NoteSection, NotesItem[]>();
  for (const item of desired) {
    const row = byId.get(item.id);
    if (row?.locked || row?.deleted_by_human || isEmptyItem(item)) continue;
    if (!row?.range_name) {
      // Already in the Doc (a render whose rows were not saved): never insert a second copy.
      if (tab.ranges.has(itemRangeName(meeting.id, item.id))) continue;
      const list = pending.get(item.section) ?? [];
      list.push(item);
      pending.set(item.section, list);
      continue;
    }
    const span = ownedSpan(tab, row);
    if (!span) continue;
    const text = formatItem({ ...item, section: row.section });
    applied.add(item.id);
    if (span.rangeText === text) continue;
    // A rewritten decision stays bold (the replaced text may take the old style or none).
    const bold = row.section === "decision" && text ? [boldLine(tabId, span.rangeStart, text)] : [];
    groups.push({ index: span.rangeStart, kind: REPLACE, requests: [replaceRange(tabId, row.range_name, text), ...bold] });
  }

  /** End of the section's last item still in the Doc (any state but removed now), else of its anchor. */
  const sectionEnd = (section: NoteSection): { after: number; afterItem: boolean } | null => {
    let after: number | null = null;
    for (const row of rows) {
      if (row.section !== section || !row.range_name || removed.has(row.id)) continue;
      const span = itemSpan(tab, row.range_name);
      if (span && (after === null || span.paraEnd > after)) after = span.paraEnd;
    }
    if (after !== null) return { after, afterItem: true };
    const anchor = sectionAnchor(meeting, section);
    const span = anchor ? itemSpan(tab, anchor) : null;
    return span ? { after: span.paraEnd, afterItem: false } : null;
  };

  for (const [section, items] of pending) {
    // After the section's end, else the end of the tab. A Doc made before "Diskuterat" existed
    // has no note heading: its notes go after "Att göra" (never under "Pågår nu").
    const end = sectionEnd(section) ?? (section === "note" && !sectionAnchor(meeting, "note") ? sectionEnd("action") : null);
    const after = end?.after ?? lastIndex;
    const afterItem = end?.afterItem ?? false;
    // Insert "\n<line>\n<line>…" just before that paragraph's newline: it is split after its text,
    // which stays as it was.
    const at = after - 1;
    const lines = items.map(formatItem);
    const requests: DocsRequest[] = [
      { insertText: { text: `\n${lines.join("\n")}`, location: { tabId, index: at } } },
    ];
    let offset = at + 1;
    for (let i = 0; i < items.length; i++) {
      requests.push({
        createNamedRange: {
          name: itemRangeName(meeting.id, items[i].id),
          range: { tabId, startIndex: offset, endIndex: offset + lines[i].length },
        },
      });
      if (items[i].section === "decision") requests.push(boldLine(tabId, offset, lines[i]));
      applied.add(items[i].id);
      offset += lines[i].length + 1;
    }
    if (!afterItem) {
      // The new paragraphs inherit the heading's style when split off it.
      requests.push({
        updateParagraphStyle: {
          range: { tabId, startIndex: at + 1, endIndex: offset - 1 },
          paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
          fields: "namedStyleType",
        },
      });
    }
    groups.push({ index: at, kind: INSERT, requests });
  }

  const head = headerGroup(meeting, tab, headerText);
  if (head.group) groups.push(head.group);
  header = head.header;

  // Highest index first; at the same index a delete runs before an insert.
  groups.sort((a, b) => b.index - a.index || a.kind - b.kind);
  return { requests: groups.flatMap((g) => g.requests), applied, removed, header };
}

/**
 * Note rows after a successful render (what Task 10 persists). Only what the plan actually did
 * changes: applied items get text, owner, due, last_rendered_text and range_name; removed items
 * are dropped; every other row (locked, deleted, skipped) is kept exactly as it was.
 */
export function renderedRows(
  meetingId: string,
  rows: NoteItemRow[],
  desired: NotesItem[],
  plan: Pick<RenderPlan, "applied" | "removed" | "lines">,
): NoteItemRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: NoteItemRow[] = rows.filter((r) => !plan.removed.has(r.id));
  const nextPos = new Map<NoteSection, number>();
  for (const r of rows) nextPos.set(r.section, Math.max(nextPos.get(r.section) ?? -1, r.position));
  for (const item of desired) {
    if (!plan.applied.has(item.id)) continue;
    const row = byId.get(item.id);
    const section = row?.section ?? item.section;
    const updated: NoteItemRow = {
      ...row, // keep the format fields (kind, anchor, done, owner_person_id, carried_from_*, copy_of)
      meeting_id: meetingId,
      id: item.id,
      section,
      text: item.text,
      owner: item.owner ?? null,
      due: item.due ?? null,
      done_when: item.doneWhen ?? null,
      // 0069: set (or cleared) only when there is a moment to speak of, so older rows keep their shape.
      ...(item.sources?.length || row?.source_segment_ids?.length
        ? { source_segment_ids: item.sources?.length ? item.sources : null, said_at_ms: item.sources?.length ? (item.saidAtMs ?? null) : null }
        : {}),
      locked: false,
      deleted_by_human: false,
      last_rendered_text: formatItem({ ...item, section }),
      range_name: row?.range_name ?? itemRangeName(meetingId, item.id),
      position: row?.range_name ? row.position : (nextPos.get(section) ?? -1) + 1,
    };
    if (plan.lines) {
      // Format layout: the exact line written, and the item's format fields.
      updated.last_rendered_text = plan.lines.get(item.id) ?? updated.last_rendered_text;
      updated.kind = kindOfSection(section);
      updated.anchor = item.anchor ?? row?.anchor ?? null;
      updated.done = item.done === true;
      updated.copy_of = item.copyOf ?? row?.copy_of ?? null;
      // A tasks copy stands for its primary's source too: done set through it reaches that
      // source (propagateDone, final review N3).
      const primary = updated.copy_of ? byId.get(updated.copy_of) : undefined;
      if (primary?.carried_from_id != null && updated.carried_from_id == null) {
        updated.carried_from_meeting = primary.carried_from_meeting ?? null;
        updated.carried_from_id = primary.carried_from_id;
      }
    }
    if (!row?.range_name) nextPos.set(section, updated.position);
    const i = out.findIndex((r) => r.id === item.id);
    if (i >= 0) out[i] = updated;
    else out.push(updated);
  }
  return out;
}

export type RenderResult =
  | { status: "ok"; rows: NoteItemRow[]; headerRendered: string | null }
  | { status: "conflict" }
  /** Nothing written and nothing to persist: a format meeting rendered without its planner. */
  | { status: "skipped"; reason: "format-planner-missing" };

let warnedPlannerMissing = false;

/**
 * One batchUpdate guarded by `revisionId` (from readItems) that renders `desired` and, with
 * `headerText`, replaces the header range. 'conflict' when the Doc moved on since that read.
 * On 'ok': `rows` to persist (see renderedRows) and the header line written (persist it as
 * `meetings.header_rendered`), or null when the header was not written.
 */
export async function renderItems(
  auth: OAuth2Client,
  meeting: MeetingRow,
  rows: NoteItemRow[],
  desired: NotesItem[],
  revisionId: string,
  headerText?: string,
  format?: Omit<FormatPlanOpts, "headerText"> & { plan: FormatPlanner },
): Promise<RenderResult> {
  desired = dedupeById(desired);
  // A format meeting rendered by code that does not know formats (e.g. a tick deployed before
  // A12): write nothing rather than v1 lines at the end of a human's Doc.
  // A topic Doc (Standard, lib/notes/topics.ts) too: planRender would write v1 lines into it.
  if ((meeting.layout === "format" || isTopicDoc(meeting)) && !format) {
    if (!warnedPlannerMissing) {
      warnedPlannerMissing = true;
      console.error(`renderItems: format meeting ${meeting.id} rendered without a format planner; nothing written`);
    }
    return { status: "skipped", reason: "format-planner-missing" };
  }
  const tab =
    snapshots.get(snapshotKey(meeting.doc_id, meeting.notes_tab_id, revisionId)) ??
    (await fetchTab(auth, meeting.doc_id, meeting.notes_tab_id));
  if (tab.revisionId !== revisionId) return { status: "conflict" };
  const plan =
    // A format meeting's planner, or a topic Doc's (a v1 meeting, lib/docs/topic-render.ts).
    format
      ? format.plan(meeting, tab, rows, desired, {
          profile: format.profile,
          ownerLabel: format.ownerLabel,
          headerText,
          newAnchors: format.newAnchors,
        })
      : planRender(meeting, tab, rows, desired, headerText);
  const ok = (): RenderResult => ({ status: "ok", rows: renderedRows(meeting.id, rows, desired, plan), headerRendered: plan.header });
  if (!plan.requests.length) return ok();
  try {
    await docsApi(auth).documents.batchUpdate({
      documentId: meeting.doc_id,
      requestBody: { requests: plan.requests, writeControl: { requiredRevisionId: revisionId } },
    });
    return ok();
  } catch (err) {
    if (isRevisionConflict(err)) return { status: "conflict" };
    throw err;
  }
}
