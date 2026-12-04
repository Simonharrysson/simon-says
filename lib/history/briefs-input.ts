import type { GoalTier } from "./audience";
import { isDecision, isTask } from "@/lib/meetings/summary";
import { countedMeetings, itemLabel, openTasks, underCheckin, type DashInput } from "@/lib/dashboard/overview";
import { isLegacyCheckin } from "@/lib/meetings/legacy-checkin";
import type { Brief, BriefLine, HistoryItem, HistoryMeeting } from "./types";

// Briefs from the history (0083, 0086): the history a viewer may read, its fingerprint and the
// "Gjort ✓" marks. Pure. Briefs are no longer built (PR E); the stored rows and these readers stay
// for the kept tables and their tests.

/** Briefs older than this are rebuilt even when the history did not change. */
export const BRIEF_MAX_AGE_DAYS = 7;
/** Above this the history is too long for one call: the oldest meetings are left out. */
export const MAX_BRIEF_HISTORY_CHARS = 600_000;
/** The shape of the stored briefs: a basis without it is from before 0086 and never shown. */
export const BRIEF_VERSION = "v2";

const collapse = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Simon Says' own ended meetings as history for the briefs: decisions, tasks written in the meeting
 * with their state NOW (a carried task is open until its chain is closed, as on Mina uppgifter),
 * the agenda labels, the meeting's title and its customer (`contexts`: context id → name). Names
 * kept. No Testmöte, nothing under an old meeting's hidden Må-runda, no carried copies.
 */
export function ownBriefHistory(orgId: string, input: DashInput, contexts: Map<string, string> = new Map(), now = new Date()): HistoryMeeting[] {
  const meetings = countedMeetings(orgId, input.meetings);
  const byId = new Map(meetings.map((m) => [m.id, m]));
  const people = new Map(input.people.map((p) => [p.id, p.name]));
  const open = new Set(
    openTasks(orgId, input, now)
      .flatMap((g) => g.tasks)
      .map((t) => t.origin)
      .filter(Boolean),
  );
  const carries = (m: (typeof meetings)[number]) => m.status === "done" && m.layout === "format";
  const items = new Map<string, HistoryItem[]>();
  for (const m of meetings) {
    const labels = Object.entries(m.agenda_labels ?? {})
      .filter(([k]) => !isLegacyCheckin(m.agenda_roles, k))
      .map(([, v]) => collapse(v));
    items.set(
      m.id,
      labels.map((l) => ({ kind: "topic", text: l, topic: null, owner: null, done: null })),
    );
  }
  for (const r of [...input.items].sort((a, b) => a.position - b.position)) {
    const m = byId.get(r.meeting_id);
    if (!m || underCheckin(m, r) || r.copy_of) continue;
    const label = itemLabel(m, r.anchor);
    const topic = label ? collapse(label) : null;
    const text = cut(collapse(r.text), 240);
    if (!text) continue;
    if (isDecision(r)) items.get(m.id)!.push({ kind: "decision", text, topic, owner: null, done: null });
    else if (isTask(r) && !r.carried_from_id) {
      const owner = (r.owner_person_id ? people.get(r.owner_person_id) : null) ?? (r.owner?.trim() || null);
      const done = carries(m) ? !open.has(`${m.id}:${r.id}`) : Boolean(r.done);
      items.get(m.id)!.push({ kind: "task", text, topic, owner, done });
    }
  }
  return meetings.map((m) => ({
    id: m.id,
    date: m.started_at.slice(0, 10),
    source: "simonsays" as const,
    subject: m.context_id ? (contexts.get(m.context_id) ?? null) : null,
    title: m.title?.trim() || null,
    items: items.get(m.id)!,
  }));
}

/** The history the briefs read: oldest first, empty meetings dropped, the oldest left out past the cap. */
export function briefHistory(...parts: HistoryMeeting[][]): HistoryMeeting[] {
  const all = parts
    .flat()
    .filter((m) => m.id && m.items.some((i) => i.kind !== "topic"))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.source === b.source ? 0 : a.source === "import" ? -1 : 1));
  let size = 0;
  const kept: HistoryMeeting[] = [];
  for (let i = all.length - 1; i >= 0; i--) {
    size += JSON.stringify(all[i]).length;
    if (size > MAX_BRIEF_HISTORY_CHARS) break;
    kept.unshift(all[i]);
  }
  return kept;
}


/** A history item's stable key (16 hex): what "Gjort ✓" stores. Its text, collapsed; the meeting is stored beside it. */
export function itemKey(text: string): string {
  const t = collapse(text).toLowerCase();
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
    b ^= b >>> 15;
  }
  return a.toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** A "Gjort ✓" (0086): the item `item` of meeting `sourceId` was marked done on `day`. */
export interface DoneMark {
  sourceId: string;
  item: string;
  /** YYYY-MM-DD. */
  day: string;
}

/** The history with the user's "Gjort ✓" applied: the item is done, and when it was marked. */
export function applyDoneMarks(history: HistoryMeeting[], marks: DoneMark[]): HistoryMeeting[] {
  if (!marks.length) return history;
  const by = new Map(marks.map((m) => [`${m.sourceId}:${m.item}`, m.day]));
  return history.map((m) => ({
    ...m,
    items: m.items.map((i) => {
      const day = m.id && i.kind !== "topic" ? by.get(`${m.id}:${itemKey(i.text)}`) : undefined;
      return day ? { ...i, done: true, marked: day } : i;
    }),
  }));
}

/** A stable fingerprint of the history (a different one: the stored briefs are out of date). */
export function briefBasisInput(history: HistoryMeeting[], tier: string): string {
  return JSON.stringify([BRIEF_VERSION, tier, history.map((m) => [m.id, m.date, m.subject ?? null, m.title ?? null, m.items.map((i) => [i.kind, i.text, i.owner, i.done, i.marked ?? null])])]);
}

/** Is a stored basis of the current shape (0086)? Older briefs are never shown. */
export const currentBasis = (basis: string | null | undefined) => Boolean(basis?.startsWith(`${BRIEF_VERSION}:`));

/** Where stored briefs belong (0083): the same tiers as goals (0082). */
export type BriefTier = GoalTier;

/**
 * Only briefs built entirely from what the viewer's current history holds: the brief text and
 * description may draw on any of its meetings, so a brief with ANY meeting or line source the
 * viewer no longer reads (removed imports, a changed audience or role) is dropped whole. The next
 * build replaces it. Lines the user marked "Gjort ✓" since are hidden at once.
 */
export function visibleBriefs(briefs: Brief[], history: HistoryMeeting[], marks: DoneMark[] = []): Brief[] {
  const ids = new Set(history.map((m) => m.id));
  const done = new Set(marks.map((m) => `${m.sourceId}:${m.item}`));
  const lines = (b: Brief) => [b.next, ...b.watch].filter((l): l is BriefLine => l !== null);
  const open = (l: BriefLine | null) => (l && !(l.item && done.has(`${l.source.id}:${l.item}`)) ? l : null);
  return briefs
    .filter((b) => b.meetings.length > 0 && b.meetings.every((id) => ids.has(id)) && lines(b).every((l) => ids.has(l.source.id)))
    .map((b) => {
      const watch = b.watch.filter((l) => open(l) !== null);
      const next = open(b.next);
      // The card's one line: the next open one when it was marked done.
      return next || !b.next ? { ...b, next, watch } : { ...b, next: watch[0] ?? null, watch: watch.slice(1) };
    });
}
