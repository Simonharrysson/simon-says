import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import { replaceRange, type DocsRequest } from "@/lib/google/docs";
import { ENKEL } from "@/lib/formats/standard";
import type { NotesItem } from "@/lib/notes/schema";
import { stockholmDay } from "@/lib/notes/tasks";
import { isTopicKey, storedTopicLabels, topicRank, type Topic } from "@/lib/notes/topics";
import { DASH, formatLine, type LineCtx } from "./format-render";
import {
  INSERT,
  REPLACE,
  boldLine,
  clean,
  dedupeById,
  deleteRuns,
  headerGroup,
  isEmptyItem,
  itemRangeName,
  itemSpan,
  ownedSpan,
  tabEnd,
  type FormatPlanOpts,
  type Group,
  type RenderPlan,
} from "./notes";
import { TOPIC_TASKS_TITLE } from "./sections";
import { paraBullet, paraInTable, paraLine, type NotesTab, type Paragraph } from "./tab";

// Rendering a topic Doc (Standard, lib/notes/topics.ts; created by lib/docs/create.ts
// `createTopicDoc`):
//
//   <header line>                       LIVE · … (header_range)
//   Närvarande: Anna Berg, Bo Ek        server row `info-narvarande`, once someone is named
//   <topic heading>                     HEADING_3, range ss-<meeting>-ag-<n>, written with its first line
//   – fact.                             ≤ 3 per topic (the engine's rule)
//   ✓ Decision.                         bold
//   ☐ Name: task (due).
//   …                                   one heading per talking point, in the order reached
//   Att göra                            HEADING_3, section_ranges.tasks: written with the first task,
//                                       deleted with the last (never an empty fixed section)
//   ☐ Name: task (due).                 the tasks copies (`<id>-t`), every task collected
//
// The v1 guarantees hold: we write only inside our own named ranges or insert NEW paragraphs, a
// person's edit locks the line, every batch is revision-guarded (renderItems). The engine's "now"
// line and its attendee items are never written: they live on the rows only (the app shows them
// live); `virtualRows` keeps them stored without a range.

/** The server row with the Närvarande line (text: the names, ", "-joined). Never Claude's (isServerItem). */
export const TOPIC_ATTENDEES_ROW = "info-narvarande";
export const TOPIC_ATTENDEES_ANCHOR = "info.narvarande";
export const TOPIC_ATTENDEES_PREFIX = "Närvarande: ";

/** Rows of the engine that a topic Doc never shows ("now", the attendee items): kept on the rows only. */
export const isVirtual = (item: Pick<NotesItem, "section" | "anchor">) =>
  (item.section === "now" || item.section === "attendees") && !item.anchor?.startsWith("info.");

/** The Närvarande server row from the engine's attendee items (null: nobody named yet). */
export function attendeesItem(items: Pick<NotesItem, "section" | "text" | "anchor">[]): NotesItem | null {
  const names: string[] = [];
  for (const i of items) {
    if (i.section !== "attendees" || i.anchor?.startsWith("info.")) continue;
    const n = clean(i.text).replace(/^Närvarande:\s*/i, "");
    if (n && !names.some((x) => x.toLocaleLowerCase("sv") === n.toLocaleLowerCase("sv"))) names.push(n);
  }
  return names.length ? { id: TOPIC_ATTENDEES_ROW, section: "note", text: names.join(", "), anchor: TOPIC_ATTENDEES_ANCHOR } : null;
}

/** The line we write for an item (placement prefix included): what `last_rendered_text` stores. */
export function topicLine(item: NotesItem, ctx: LineCtx): string {
  if (item.anchor === TOPIC_ATTENDEES_ANCHOR) return `${TOPIC_ATTENDEES_PREFIX}${clean(item.text)}`;
  const line = formatLine(item, ctx);
  return isTopicKey(item.anchor) && topicRank(item.section) === 0 ? `${DASH}${line}` : line;
}

/** The line context of a topic Doc: owners by name (the person's own name, as said). */
export function topicLineCtx(meeting: Pick<MeetingRow, "started_at">, opts: Pick<FormatPlanOpts, "profile" | "ownerLabel">): LineCtx {
  return { profile: opts.profile, ownerLabel: opts.ownerLabel, ...(meeting.started_at ? { today: stockholmDay(meeting.started_at) } : {}) };
}

/**
 * The topics as they stand in the Doc: each stored `ag-*` range's paragraph is its heading. A
 * deleted one is gone, with its last stored label (`storedTopicLabels`), so Claude naming it again
 * never brings it back (findTopic sends that to the current topic).
 */
export function topicsFromDoc(tab: NotesTab, sectionRanges: Record<string, unknown>, rows: Pick<NoteItemRow, "anchor">[] = []): Topic[] {
  const out: Topic[] = [];
  const last = storedTopicLabels(sectionRanges);
  for (const [key, name] of Object.entries(sectionRanges)) {
    if (!isTopicKey(key) || typeof name !== "string") continue;
    const span = itemSpan(tab, name);
    const label = span ? clean(span.paraText) : "";
    out.push(label ? { key, label } : { key, label: last[key] ?? "", gone: true });
  }
  // A key only rows still carry (its range never stored): gone, but its number stays taken.
  for (const r of rows) if (isTopicKey(r.anchor) && !out.some((t) => t.key === r.anchor)) out.push({ key: r.anchor, label: last[r.anchor] ?? "", gone: true });
  return out.sort((a, b) => Number(a.key.slice(3)) - Number(b.key.slice(3)));
}

export interface TopicPlanOpts extends FormatPlanOpts {
  /** The topics this render knows: those in the Doc plus any the engine started this tick. */
  topics: Topic[];
}

export interface TopicRenderPlan extends RenderPlan {
  lines: Map<string, string>;
  /** Topic headings written in this batch: store `section_ranges[key] = name`. */
  newTopics: { key: string; name: string }[];
}

interface Para {
  text: string;
  heading: boolean;
  name: string;
  bold: boolean;
}

interface Slot {
  at: number;
  after: Paragraph;
  order: number;
  paras: Para[];
  ids: { id: string; line: string }[];
}

const keyNo = (k: string) => Number(k.slice(3));

/**
 * The requests that take a topic Doc from `rows` to `desired` (the same contract as v1's
 * planRender: highest index first, `tabId` on every request):
 * - changed unlocked lines: replaced in their range; unlocked lines no longer desired: deleted;
 * - a new fact, decision or task under its topic, before our first line of a later kind (facts,
 *   then decisions, then tasks); a topic's first line comes with its heading, after everything
 *   written so far and before "Att göra";
 * - a tasks copy at the end of "Att göra"; the Närvarande line after the header line;
 * - "now" and the attendee items: applied, never written (`virtualRows`);
 * - a heading of ours left without any line under it is deleted;
 * - locked, deleted, suggested-on and empty items are never touched or (re-)added.
 */
export function planTopicRender(
  meeting: MeetingRow,
  tab: NotesTab,
  rows: NoteItemRow[],
  desired: NotesItem[],
  opts: TopicPlanOpts,
): TopicRenderPlan {
  desired = dedupeById(desired);
  const tabId = meeting.notes_tab_id;
  const ctx = topicLineCtx(meeting, opts);
  const ranges = (meeting.section_ranges ?? {}) as Record<string, unknown>;
  const rangeOf = (key: string) => (typeof ranges[key] === "string" ? (ranges[key] as string) : null);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const desiredIds = new Set(desired.map((d) => d.id));
  const groups: Group[] = [];
  const applied = new Set<string>();
  const removed = new Set<string>();
  const lines = new Map<string, string>();

  // Removals (v1 rules): only a paragraph that holds nothing but our line.
  for (const row of rows) {
    if (desiredIds.has(row.id) || !row.range_name) continue;
    const span = ownedSpan(tab, row);
    if (!span || span.paraText !== row.last_rendered_text) continue;
    removed.add(row.id);
  }

  // Headings of ours with nothing left under them (every line removed, none coming): deleted too.
  const lineAnchors = new Set(desired.filter((d) => !isEmptyItem(d)).map((d) => d.anchor));
  const headingRows: NoteItemRow[] = [];
  const headingStarts = (): number[] =>
    Object.keys(ranges)
      .filter(isTopicKey)
      .map((k) => itemSpan(tab, rangeOf(k)!)?.paraStart)
      .filter((x): x is number => x !== undefined);
  const tasksSpan = rangeOf("tasks") ? itemSpan(tab, rangeOf("tasks")!) : null;
  const boundaries = () => [...headingStarts(), ...(tasksSpan ? [tasksSpan.paraStart] : [])];
  const blockEnd = (start: number) => {
    const after = boundaries().filter((b) => b > start);
    return after.length ? Math.min(...after) : tabEnd(tab);
  };
  // "Att göra" too (review 2026-12-03, no empty fixed sections): written with the first task, gone
  // with the last; its range name stays in section_ranges, so the next task writes it again.
  for (const key of [...Object.keys(ranges).filter(isTopicKey), ...(rangeOf("tasks") ? ["tasks"] : [])]) {
    if (lineAnchors.has(key)) continue;
    const name = rangeOf(key)!;
    const span = itemSpan(tab, name);
    if (!span || span.ambiguous || span.suggested || span.rangeText !== span.paraText || span.paraText.includes("\n")) continue;
    // Only when nothing at all (ours or a person's) is left between it and the next heading.
    const end = blockEnd(span.paraStart);
    const rest = tab.paragraphs.filter(
      (p) => p.start >= span.paraEnd && p.start < end && paraLine(p).trim() !== "" && !rows.some((r) => removed.has(r.id) && r.range_name && itemSpan(tab, r.range_name)?.paraStart === p.start),
    );
    if (rest.length) continue;
    const pseudo = { id: `heading:${key}`, section: "note", range_name: name, last_rendered_text: span.paraText, locked: false, deleted_by_human: false } as NoteItemRow;
    headingRows.push(pseudo);
    removed.add(pseudo.id);
  }
  const allRows = [...rows, ...headingRows];
  groups.push(...deleteRuns(tab, allRows, removed, { keepHumanNewline: true }));
  const doomed: { start: number; end: number }[] = [];
  for (const id of removed) {
    const row = allRows.find((r) => r.id === id)!;
    const span = itemSpan(tab, row.range_name!);
    if (span) doomed.push({ start: span.paraStart, end: span.paraEnd });
  }
  const alive = (p: Paragraph) => !doomed.some((d) => p.start >= d.start && p.start < d.end);
  const usable = (from: number, limit: number) =>
    tab.paragraphs.filter((p) => p.start >= from && p.start < limit && !paraInTable(p) && paraLine(p).trim() !== "" && alive(p));

  // Changes, and the new items to place.
  const fresh: NotesItem[] = [];
  for (const item of desired) {
    const row = byId.get(item.id);
    if (isVirtual(item)) {
      // Kept on the rows only (virtualRows): never a line in the Doc.
      applied.add(item.id);
      lines.set(item.id, clean(item.text));
      continue;
    }
    if (row?.locked || row?.deleted_by_human || isEmptyItem(item)) continue;
    if (!row?.range_name) {
      if (tab.ranges.has(itemRangeName(meeting.id, item.id))) continue;
      fresh.push(item);
      continue;
    }
    const span = ownedSpan(tab, row);
    if (!span) continue;
    const text = topicLine({ ...item, section: row.section, anchor: row.anchor ?? item.anchor }, ctx);
    applied.add(item.id);
    lines.set(item.id, text);
    if (span.rangeText === text) continue;
    const bold = row.section === "decision" && text ? [boldLine(tabId, span.rangeStart, text)] : [];
    groups.push({ index: span.rangeStart, kind: REPLACE, requests: [replaceRange(tabId, row.range_name, text), ...bold] });
  }

  /** Our lines' kind rank by paragraph start (for facts → decisions → tasks). */
  const ourRank = new Map<number, number>();
  for (const r of rows) {
    if (!r.range_name || r.deleted_by_human || removed.has(r.id) || !isTopicKey(r.anchor)) continue;
    const span = itemSpan(tab, r.range_name);
    if (span) ourRank.set(span.paraStart, topicRank(r.section));
  }

  const topicByKey = new Map(opts.topics.filter((t) => !t.gone).map((t) => [t.key, t]));
  const para = (item: NotesItem, line: string): Para => ({ text: line, heading: false, name: itemRangeName(meeting.id, item.id), bold: item.section === "decision" });
  const slots: Slot[] = [];
  const newBlocks = new Map<string, Slot>();
  const newTopics: { key: string; name: string }[] = [];

  /** The paragraph a new topic block goes after: the last one before "Att göra" (else the end). */
  const topicsEnd = (): Paragraph | undefined => usable(1, tasksSpan ? tasksSpan.paraStart : tabEnd(tab)).at(-1);

  fresh.forEach((item, order) => {
    const line = topicLine(item, ctx);
    const key = item.anchor;
    if (key === TOPIC_ATTENDEES_ANCHOR) {
      const span = meeting.header_range ? itemSpan(tab, meeting.header_range) : null;
      const header = span ? tab.paragraphs.find((p) => p.start === span.paraStart) : undefined;
      if (!header) return;
      slots.push({ at: header.end - 1, after: header, order: -1, paras: [para(item, line)], ids: [{ id: item.id, line }] });
      return;
    }
    if (key === "tasks") {
      const tasksName = rangeOf("tasks");
      if (!tasksName) return;
      if (!tasksSpan) {
        // The first task: "Att göra" is written with it, at the end, after every topic block.
        let block = newBlocks.get("tasks");
        if (!block) {
          const after = usable(1, tabEnd(tab) + 1).at(-1);
          if (!after) return;
          block = { at: after.end - 1, after, order: 1e9, paras: [{ text: TOPIC_TASKS_TITLE, heading: true, name: tasksName, bold: false }], ids: [] };
          newBlocks.set("tasks", block);
          slots.push(block);
        }
        block.paras.push(para(item, line));
        block.ids.push({ id: item.id, line });
        return;
      }
      const heading = tab.paragraphs.find((p) => p.start === tasksSpan.paraStart);
      const after = usable(tasksSpan.paraStart, tabEnd(tab) + 1).at(-1) ?? heading;
      if (!after) return;
      slots.push({ at: after.end - 1, after, order: 1e9 + order, paras: [para(item, line)], ids: [{ id: item.id, line }] });
      return;
    }
    if (!isTopicKey(key)) return;
    const rank = topicRank(item.section);
    const name = rangeOf(key);
    const span = name ? itemSpan(tab, name) : null;
    if (span) {
      // Under its heading: before our first line of a later kind, else after the block's last line.
      const paras = usable(span.paraStart, blockEnd(span.paraStart));
      const later = paras.findIndex((p, k) => k > 0 && (ourRank.get(p.start) ?? -1) > rank);
      const after = later > 0 ? paras[later - 1] : paras.at(-1);
      if (!after) return;
      slots.push({ at: after.end - 1, after, order: keyNo(key) * 1e6 + rank * 1e4 + order, paras: [para(item, line)], ids: [{ id: item.id, line }] });
      return;
    }
    // A topic without a heading: a new one (never one a person deleted: it is not in `topics`).
    const topic = topicByKey.get(key);
    if (!topic || name) return;
    let block = newBlocks.get(key);
    if (!block) {
      const after = topicsEnd();
      if (!after) return;
      const headingName = itemRangeName(meeting.id, key);
      block = { at: after.end - 1, after, order: keyNo(key) * 1e6 + 9e5, paras: [{ text: clean(topic.label), heading: true, name: headingName, bold: false }], ids: [] };
      newBlocks.set(key, block);
      newTopics.push({ key, name: headingName });
      slots.push(block);
    }
    block.paras.push(para(item, line));
    block.ids.push({ id: item.id, line });
  });
  // Lines of a new topic in its order: facts, decisions, tasks (the heading first). "Att göra" keeps its order.
  for (const [key, block] of newBlocks) {
    if (key === "tasks") continue;
    const [heading, ...rest] = block.paras;
    const rankOf = (p: Para) => topicRank(fresh.find((f) => itemRangeName(meeting.id, f.id) === p.name)?.section ?? "note");
    block.paras = [heading, ...rest.map((p, i) => ({ p, i })).sort((a, b) => rankOf(a.p) - rankOf(b.p) || a.i - b.i).map((x) => x.p)];
  }

  // One insert per index (two inserts at one index would come out reversed).
  const byAt = new Map<number, Slot[]>();
  for (const s of slots) byAt.set(s.at, [...(byAt.get(s.at) ?? []), s]);
  for (const [at, list] of byAt) {
    list.sort((a, b) => a.order - b.order);
    groups.push(insertGroup(tabId, at, list[0].after, list.flatMap((s) => s.paras)));
    for (const s of list) {
      for (const { id, line } of s.ids) {
        applied.add(id);
        lines.set(id, line);
      }
    }
  }

  const head = headerGroup(meeting, tab, opts.headerText);
  if (head.group) groups.push(head.group);

  groups.sort((a, b) => b.index - a.index || a.kind - b.kind);
  // Pseudo heading rows are not rows: never reported as removed.
  for (const r of headingRows) removed.delete(r.id);
  return { requests: groups.flatMap((g) => g.requests), applied, removed, header: head.header, lines, newTopics };
}

/**
 * The topic Doc's writer for anyone outside the tick (PR #114's app edits, lib/document/doc-write.ts):
 * the topics read from the Doc's headings, owners by name. Pick it for a meeting where
 * `isTopicDoc(meeting)` (lib/notes/topics.ts) holds, as `planFormatRender` for `layout === "format"`;
 * `planRender` would write v1 lines into a topic Doc (renderItems refuses that: "skipped").
 */
export function planTopicDocRender(meeting: MeetingRow, tab: NotesTab, rows: NoteItemRow[], desired: NotesItem[], headerText?: string): TopicRenderPlan {
  return planTopicRender(meeting, tab, rows, desired, {
    profile: ENKEL,
    ownerLabel: (owner) => owner,
    headerText,
    topics: topicsFromDoc(tab, meeting.section_ranges ?? {}, rows),
  });
}

/** The requests for the paragraphs placed at one index, after paragraph `after`. */
function insertGroup(tabId: string, at: number, after: Paragraph, paras: Para[]): Group {
  const range = (startIndex: number, endIndex: number) => ({ tabId, startIndex, endIndex });
  const requests: DocsRequest[] = [{ insertText: { text: `\n${paras.map((p) => p.text).join("\n")}`, location: { tabId, index: at } } }];
  const starts: number[] = [];
  let offset = at + 1;
  for (const p of paras) {
    starts.push(offset);
    offset += p.text.length + 1;
  }
  const end = offset - 1;
  // The new paragraphs inherit `after`'s style and bullet: ours are plain lines and headings.
  if (paraBullet(after)) requests.push({ deleteParagraphBullets: { range: range(at + 1, end) } });
  paras.forEach((p, i) => {
    requests.push({
      updateParagraphStyle: {
        range: range(starts[i], starts[i] + p.text.length),
        paragraphStyle: {
          namedStyleType: p.heading ? "HEADING_3" : "NORMAL_TEXT",
          ...(paraBullet(after) ? { indentStart: { magnitude: 0, unit: "PT" }, indentFirstLine: { magnitude: 0, unit: "PT" } } : {}),
        },
        fields: paraBullet(after) ? "namedStyleType,indentStart,indentFirstLine" : "namedStyleType",
      },
    });
  });
  // Inserted text takes the previous character's style (bold, link, …): ours is plain.
  requests.push({
    updateTextStyle: {
      range: range(at + 1, end),
      textStyle: { bold: false, italic: false, underline: false, strikethrough: false },
      fields: "bold,italic,underline,strikethrough,link",
    },
  });
  paras.forEach((p, i) => {
    requests.push({ createNamedRange: { name: p.name, range: range(starts[i], starts[i] + p.text.length) } });
    if (p.bold) requests.push(boldLine(tabId, starts[i], p.text));
  });
  return { index: at, kind: INSERT, requests };
}

/**
 * Rows after a topic render (renderItems' `renderedRows`, then this): the engine's "now" and
 * attendee rows have no range and no rendered line (they are never in the Doc), and keep their
 * stored position.
 */
export function virtualRows(rows: NoteItemRow[], before: NoteItemRow[]): NoteItemRow[] {
  const prev = new Map(before.map((r) => [r.id, r]));
  return rows.map((r) =>
    isVirtual({ section: r.section, anchor: r.anchor ?? undefined })
      ? { ...r, range_name: null, last_rendered_text: null, position: prev.get(r.id)?.position ?? r.position }
      : r,
  );
}
