// The pure pieces of the notes writer (no Google client), so browser code such as the start-card
// preview (lib/meetings/start-preview.ts → lib/document/model.ts) can use them without pulling
// googleapis into the client bundle. lib/docs/notes.ts re-exports all of them.
import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import type { FormatProfile } from "@/lib/formats/schema";
import { replaceRange, type DocsRequest } from "@/lib/google/docs-requests";
import type { NotesItem } from "@/lib/notes/schema";
import type { NotesTab } from "./tab";

export function clean(s: string): string {
  // Newlines, vertical tab (Docs' soft line break), other control and separator characters → space.
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

export function toNotesItem(row: NoteItemRow): NotesItem {
  return {
    id: row.id,
    section: row.section,
    text: row.text,
    ...(row.owner ? { owner: row.owner } : {}),
    ...(row.due ? { due: row.due } : {}),
    ...(row.done_when ? { doneWhen: row.done_when } : {}),
    ...(row.due_date ? { dueDate: row.due_date } : {}),
    // Format fields only when set, so a v1 row maps to exactly the v1 item.
    ...(row.anchor ? { anchor: row.anchor } : {}),
    ...(row.done ? { done: true } : {}),
    ...(row.copy_of ? { copyOf: row.copy_of } : {}),
    ...(row.carried_from_id != null ? { carried: true } : {}),
    // 0069: never on a carried row (its moment was in another meeting).
    ...(row.carried_from_id == null && row.source_segment_ids?.length ? { sources: row.source_segment_ids } : {}),
    ...(row.carried_from_id == null && row.source_segment_ids?.length && typeof row.said_at_ms === "number" ? { saidAtMs: Number(row.said_at_ms) } : {}),
  };
}

export const itemRangeName = (meetingId: string, itemId: string) => `ss-${meetingId}-${itemId}`;

/** A decision line in bold ("✓ …"): the same request for an insert and an in-place rewrite. */
export function boldLine(tabId: string, start: number, text: string): DocsRequest {
  return { updateTextStyle: { range: { tabId, startIndex: start, endIndex: start + text.length }, textStyle: { bold: true }, fields: "bold" } };
}


export interface ItemSpan {
  rangeStart: number;
  rangeEnd: number;
  /** Text inside the range (parts joined by the text between them). */
  rangeText: string;
  /** From the start of the first paragraph the range touches to the end of the last one. */
  paraStart: number;
  paraEnd: number;
  /** Those paragraphs' text, trailing newline dropped. */
  paraText: string;
  /** More than one named range carries this name (e.g. a copy-paste). */
  ambiguous: boolean;
  /** A human's pending suggestion touches these paragraphs. */
  suggested: boolean;
}

/** Where a named range sits, or null when it is gone or empty (deleted by a human). */
export function itemSpan(tab: NotesTab, name: string): ItemSpan | null {
  const entries = tab.ranges.get(name);
  const parts = (entries ?? []).flat().filter((p) => p.end > p.start);
  if (!parts.length) return null;
  const rangeStart = Math.min(...parts.map((p) => p.start));
  const rangeEnd = Math.max(...parts.map((p) => p.end));
  let touched = tab.paragraphs.filter((p) => p.start < rangeEnd && p.end > rangeStart);
  if (!touched.length) return null;
  // A range in a table cell (A1 human stage: typing at a cell's edge lands outside the range):
  // the span is the whole cell, so any edit anywhere in it makes rangeText differ from paraText.
  const cell = touched[0].inTable;
  if (cell) {
    touched = tab.paragraphs.filter(
      (p) => p.inTable && p.inTable.table === cell.table && p.inTable.row === cell.row && p.inTable.col === cell.col,
    );
  }
  const first = tab.paragraphs.indexOf(touched[0]);
  const last = tab.paragraphs.indexOf(touched[touched.length - 1]);
  const paras = tab.paragraphs.slice(first, last + 1);
  const joined = paras.map((p) => p.text).join("");
  const paraStart = paras[0].start;
  const paraEnd = paras[paras.length - 1].end;
  return {
    rangeStart,
    rangeEnd,
    rangeText: joined.slice(rangeStart - paraStart, rangeEnd - paraStart),
    paraStart,
    paraEnd,
    paraText: joined.endsWith("\n") ? joined.slice(0, -1) : joined,
    ambiguous: (entries?.length ?? 0) > 1,
    suggested: paras.some((p) => p.suggested),
  };
}

/** Requests that go together at one Doc index (sorted highest index first, then by kind). */
export type Group = { index: number; kind: 0 | 1 | 2; requests: DocsRequest[] };
export const DELETE = 0;
export const INSERT = 1;
export const REPLACE = 2;

/**
 * An item's span when we may write to it: present, unique, its range covering its whole
 * paragraph(s), and (except "now") those paragraphs exactly what we rendered. A range that no
 * longer covers its paragraph (e.g. an edge character deleted and retyped, which lands outside
 * the range) would make a replace leave that character behind, so it is not written either.
 */
export function ownedSpan(tab: NotesTab, row: NoteItemRow): ItemSpan | null {
  if (!row.range_name || row.locked || row.deleted_by_human) return null;
  const span = itemSpan(tab, row.range_name);
  if (!span || span.ambiguous || span.suggested || span.rangeText !== span.paraText) return null;
  if (row.section !== "now" && span.paraText !== row.last_rendered_text) return null;
  // "now" is never locked, but a paragraph a human typed after Enter inside its range is theirs:
  // replacing the range would erase it. (Our "now" text is always one paragraph.)
  if (row.section === "now" && span.paraText.includes("\n")) return null;
  return span;
}

export interface RenderPlan {
  requests: DocsRequest[];
  /** Items whose line in the Doc is now `formatItem(item)`: replaced, inserted, or already equal. */
  applied: Set<string>;
  /** Unlocked items whose paragraph and range are deleted. */
  removed: Set<string>;
  /** The header line written, if the header is replaced. */
  header: string | null;
  /**
   * Format layout only: the exact line now in the Doc per applied item (incl. a "– " or
   * "Närvarande: " prefix). renderedRows stores it as `last_rendered_text`; v1 plans leave it out.
   */
  lines?: Map<string, string>;
}

/** What `renderItems` passes to the injected format planner (pre-flight F12: no import cycle). */
export interface FormatPlanOpts {
  profile: FormatProfile;
  ownerLabel(owner: string): string;
  headerText?: string;
  newAnchors?: { key: string; start: number; end: number }[];
}
export type FormatPlanner = (
  meeting: MeetingRow,
  tab: NotesTab,
  rows: NoteItemRow[],
  desired: NotesItem[],
  opts: FormatPlanOpts,
) => RenderPlan;

/** An item we refuse to render: nothing visible left after cleaning. */
export const isEmptyItem = (item: NotesItem) => clean(item.text) === "";

/** One item per id, the last occurrence winning (at the first occurrence's place). Same array when there is no duplicate. */
export function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) byId.set(item.id, item);
  return byId.size === items.length ? items : [...byId.values()];
}

/** End of the tab's last paragraph (a Doc never ends in a table). */
export const tabEnd = (tab: NotesTab) => (tab.paragraphs.length ? tab.paragraphs[tab.paragraphs.length - 1].end : 1);

/**
 * Delete requests for the `removed` rows' paragraphs and ranges (each must have an owned span):
 * adjacent paragraphs become one run, so deletes never overlap; a run reaching the end of the tab
 * takes the newline before it instead (the final newline cannot be deleted).
 */
export function deleteRuns(
  tab: NotesTab,
  rows: NoteItemRow[],
  removed: Set<string>,
  opts: { keepHumanNewline?: boolean } = {},
): Group[] {
  const tabId = tab.tabId;
  const lastIndex = tabEnd(tab);
  const doomed: { start: number; end: number; name: string }[] = [];
  for (const row of rows) {
    if (!removed.has(row.id)) continue;
    const span = ownedSpan(tab, row);
    if (!span) continue;
    doomed.push({ start: span.paraStart, end: span.paraEnd, name: row.range_name! });
  }
  doomed.sort((a, b) => a.start - b.start);
  const runs: { start: number; end: number; names: string[] }[] = [];
  for (const d of doomed) {
    const run = runs.at(-1);
    if (run && d.start <= run.end) {
      run.end = Math.max(run.end, d.end);
      run.names.push(d.name);
    } else runs.push({ start: d.start, end: d.end, names: [d.name] });
  }
  const groups: Group[] = [];
  // Paragraphs of our rows that stay (their newline may be taken by a run at the end of the tab).
  const kept = rows
    .filter((r) => r.range_name && !removed.has(r.id) && !r.deleted_by_human)
    .map((r) => itemSpan(tab, r.range_name!))
    .filter((x): x is ItemSpan => x !== null);
  const tables = tab.tables ?? [];
  for (const run of runs) {
    const isLast = run.end >= lastIndex;
    // Format layout: the newline before the run belongs to a human paragraph (or ends a table,
    // which the API refuses to delete) → leave it (and our now-empty last paragraph) rather than
    // merge the human's text into our paragraph.
    const prevIsHuman =
      opts.keepHumanNewline &&
      run.start > 1 &&
      (tables.some((t) => t.end === run.start) || !kept.some((sp) => run.start - 1 >= sp.paraStart && run.start - 1 < sp.paraEnd));
    const start = isLast && !prevIsHuman ? Math.max(1, run.start - 1) : run.start;
    let end = isLast ? lastIndex - 1 : run.end;
    // Format layout: never the newline directly before a table (API 400 "Invalid deletion range",
    // measured: check-agenda-render tablenl): our text goes, an empty paragraph stays.
    const beforeTable = opts.keepHumanNewline && !isLast && tables.some((t) => t.start === run.end);
    if (beforeTable) end = run.end - 1;
    const requests: DocsRequest[] = run.names.map((name) => ({ deleteNamedRange: { name, tabsCriteria: { tabIds: [tabId] } } }));
    if (end > start) requests.push({ deleteContentRange: { range: { tabId, startIndex: start, endIndex: end } } });
    // Parked N4: that empty paragraph would keep our bullet or our (c) indent (a stray "●" above
    // the table): reset both, in the same batch. Only when it is empty: the run is whole
    // paragraphs of ours (start = run.start), so all that is left at `start` is the newline.
    if (beforeTable && start === run.start && end === run.end - 1) {
      const range = { tabId, startIndex: start, endIndex: start + 1 };
      requests.push(
        { deleteParagraphBullets: { range } },
        {
          updateParagraphStyle: {
            range,
            paragraphStyle: { indentStart: { magnitude: 0, unit: "PT" }, indentFirstLine: { magnitude: 0, unit: "PT" } },
            fields: "indentStart,indentFirstLine",
          },
        },
      );
    }
    groups.push({ index: start, kind: DELETE, requests });
  }
  return groups;
}

/**
 * The header (LIVE) line: replaced only while its range covers exactly the single paragraph we
 * last wrote (null = not recorded yet: the coverage check alone).
 */
export function headerGroup(meeting: MeetingRow, tab: NotesTab, headerText: string | undefined): { group: Group | null; header: string | null } {
  if (headerText === undefined || !meeting.header_range) return { group: null, header: null };
  const span = itemSpan(tab, meeting.header_range);
  const text = clean(headerText);
  const owned =
    span &&
    !span.ambiguous &&
    !span.suggested &&
    span.rangeText === span.paraText &&
    !span.paraText.includes("\n") &&
    (meeting.header_rendered == null || span.paraText === meeting.header_rendered);
  if (owned && text !== "" && span.rangeText !== text) {
    return {
      group: { index: span.rangeStart, kind: REPLACE, requests: [replaceRange(meeting.notes_tab_id, meeting.header_range, text)] },
      header: text,
    };
  }
  return { group: null, header: null };
}
