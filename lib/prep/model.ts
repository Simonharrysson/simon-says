import type { ItemRole } from "@/lib/db/types";
import type { FormatProfile } from "@/lib/formats/schema";
import { isOtherLabel, OTHER_TOPICS, skeletonOutline } from "@/lib/formats/skeleton";

// "Förbered möte", in the app (0096): the prepared agenda of an upcoming meeting, edited in Simon
// Says and saved per meeting (`meeting_preps`). Pure: the editor, the routes, the start and the
// Nästa möte card share these rules. The förening's text is shown, never logged.

/** One agenda item. `role` as the meeting's outline has it; "followup" is "Från förra veckan". */
export interface PrepItem {
  /** Stable within the prep: `f:<n>` (from the format), `followup`, `goal:<goal id>` or `a:<random>`. */
  id: string;
  label: string;
  role: ItemRole;
  /** The preparer's note under the item (optional; shown in the document under its heading). */
  note?: string;
  /** "Mål att ta upp": the org_goals id it came from. */
  goalId?: string;
}

/** A saved prepared agenda, as the app reads it (`meeting_preps`). */
export interface MeetingPrep {
  id: string;
  org_id: string;
  slot: string;
  /** `YYYY-MM-DD` (Stockholm). */
  meeting_date: string;
  /** `HH:MM`, or null. */
  meeting_time: string | null;
  title: string | null;
  group_id: string | null;
  private: boolean;
  items: PrepItem[];
  prepared_by: string | null;
  /** When a meeting started from it (0096): set once by the server, never cleared. */
  used_at: string | null;
  updated_at: string;
}

/** Where "Från förra veckan" takes its open tasks from (lib/prep/store.ts carriedPreview). */
export type CarryOrigin = { kind: "meeting" | "import" | "too_old"; date: string } | { kind: "none" };

/** One open task the meeting will carry: its text and owner, nothing inferred. */
export interface CarriedLine {
  id: string;
  text: string;
  /** The owner as the meeting will group it (a role or a name), or null. */
  owner: string | null;
}

export const PREP_COLUMNS = "id, org_id, slot, meeting_date, meeting_time, title, group_id, private, items, prepared_by, used_at, updated_at";

export const MAX_ITEMS = 40;
export const LABEL_MAX = 200;
export const NOTE_MAX = 1000;
/** "Från förra veckan": the item the start carries last meeting's open tasks into. */
export const FOLLOWUP_ID = "followup";
export const FOLLOWUP_LABEL = "Från förra veckan";

const ROLES: readonly ItemRole[] = ["procedural", "followup", "other", "topic"];
const ID = /^[A-Za-z0-9:_-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One line of text: no control characters, single spaces, trimmed. */
export function oneLine(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/** A note keeps its line breaks (at most two in a row), nothing else invisible. */
export function cleanNote(s: string): string {
  return (
    s
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

/**
 * The items of a request body, cleaned, or null when the body is malformed (not an array, too
 * many, an unknown role, a bad id). Empty labels are dropped (a row the preparer cleared), except
 * "Från förra veckan", which keeps its name. At most one follow-up item; ids unique.
 */
export function normalizeItems(raw: unknown): PrepItem[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_ITEMS) return null;
  const out: PrepItem[] = [];
  const ids = new Set<string>();
  let followup = false;
  for (const r of raw) {
    if (!r || typeof r !== "object") return null;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || !ID.test(o.id) || typeof o.label !== "string" || !ROLES.includes(o.role as ItemRole)) return null;
    if (o.note !== undefined && o.note !== null && typeof o.note !== "string") return null;
    if (o.goalId !== undefined && o.goalId !== null && (typeof o.goalId !== "string" || !UUID.test(o.goalId))) return null;
    if (ids.has(o.id)) return null;
    ids.add(o.id);
    const role = o.role as ItemRole;
    if (role === "followup") {
      if (followup) return null;
      followup = true;
    }
    const label = role === "followup" ? FOLLOWUP_LABEL : oneLine(o.label).slice(0, LABEL_MAX);
    if (!label) continue;
    const note = typeof o.note === "string" ? cleanNote(o.note).slice(0, NOTE_MAX) : "";
    out.push({ id: o.id, label, role, ...(note ? { note } : {}), ...(typeof o.goalId === "string" ? { goalId: o.goalId.toLowerCase() } : {}) });
  }
  return out;
}

/** Stored items (jsonb) as the app reads them: anything malformed is left out, never thrown. */
export function readItems(raw: unknown): PrepItem[] {
  if (!Array.isArray(raw)) return [];
  return withoutDuplicateOther(raw.flatMap((r) => normalizeItems([r]) ?? []).slice(0, MAX_ITEMS));
}

/**
 * One catch-all per agenda. A prep saved before the rule may hold both the default "Övriga
 * punkter" and the format's own "Övrigt": the default goes, but only when nobody touched it (still
 * the format's item, its name, no note, no goal). Anything the preparer wrote stays.
 */
export function withoutDuplicateOther(items: PrepItem[]): PrepItem[] {
  const untouched = (i: PrepItem) => i.id.startsWith("f:") && i.role === "topic" && i.label === OTHER_TOPICS && !i.note && !i.goalId;
  if (!items.some((i) => untouched(i)) || !items.some((i) => !untouched(i) && isOtherLabel(i.label))) return items;
  return items.filter((i) => !untouched(i));
}

/**
 * A new agenda's items: the format's own (its items in order, one catch-all — its own "Övrigt" or
 * else "Övriga punkter" — and the ones it keeps last), with "Från förra veckan" first after the procedural opening when the format has
 * none (Standard and Tom have no follow-up item of their own).
 */
export function initialItems(profile: FormatProfile): PrepItem[] {
  const items: PrepItem[] = skeletonOutline(profile).map((o, i) =>
    o.role === "followup" ? { id: FOLLOWUP_ID, label: FOLLOWUP_LABEL, role: "followup" } : { id: `f:${i + 1}`, label: o.label, role: o.role },
  );
  if (items.some((i) => i.role === "followup")) return items;
  const at = items.findIndex((i) => i.role !== "procedural");
  const followup: PrepItem = { id: FOLLOWUP_ID, label: FOLLOWUP_LABEL, role: "followup" };
  return at < 0 ? [...items, followup] : [...items.slice(0, at), followup, ...items.slice(at)];
}

/** The meeting's outline from a prepared agenda (`meetings.agenda_outline`, keys `ag-1` … in order). */
export function prepOutline(items: PrepItem[]): { key: string; label: string; role: ItemRole; note?: string }[] {
  return items
    .filter((i) => i.label.trim())
    .slice(0, MAX_ITEMS)
    .map((i, n) => ({ key: `ag-${n + 1}`, label: i.label.trim().slice(0, 300), role: i.role, ...(i.note ? { note: i.note } : {}) }));
}

// ---------------------------------------------------------------------------------------------
// Which meeting a prep is for

/** The slot of a meeting: its calendar event, else its date. */
export function slotFor(at: { eventId?: string | null; date: string }): string {
  return at.eventId ? `event:${at.eventId}` : `date:${at.date}`;
}

/**
 * The one rule (the card, the start screen and the start): the prep for a meeting. A meeting from
 * a calendar event has only that event's prep; a meeting without one only its day's (`date:`)
 * prep. Never another event's, never a used one.
 */
export function pickPrep<P extends Pick<MeetingPrep, "slot" | "meeting_date" | "used_at">>(preps: P[], at: { eventId?: string | null; date: string }): P | null {
  return preps.find((p) => !p.used_at && prepIsForMeeting(p, { calendarEventId: at.eventId ?? null, today: at.date })) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Starting from it (lib/meetings/start.ts checks both; the start screen offers by them)

/** Was this prep made for the meeting being started: its calendar event exactly, else (no event) today's date prep? */
export function prepIsForMeeting(prep: Pick<MeetingPrep, "slot" | "meeting_date">, at: { calendarEventId: string | null; today: string }): boolean {
  // A calendar event on either side: exactly that event (event A never takes event B's agenda).
  if (at.calendarEventId || prep.slot.startsWith("event:")) return prep.slot === `event:${at.calendarEventId}`;
  // No event: the day's agenda.
  return prep.slot === `date:${at.today}`;
}

/** Does the meeting's audience equal the prep's: the same group, the same Privat möte, no customer? */
export function prepFitsAudience(prep: Pick<MeetingPrep, "group_id" | "private">, meeting: { groupId: string | null; private: boolean; customerId: string | null }): boolean {
  return prep.group_id === meeting.groupId && prep.private === meeting.private && !meeting.customerId;
}

/**
 * The group the start screen preselects ("Möte för"): the starter's own, unless a whole-org agenda
 * was prepared for this meeting; then the whole org, so the agenda shows by default (a group can
 * still be picked; the agenda's switch then hides).
 */
export function startGroup(ownGroupId: string | null, prep: Pick<MeetingPrep, "group_id" | "private"> | null): string | null {
  return prep && prep.group_id === null && !prep.private ? null : ownGroupId;
}

// ---------------------------------------------------------------------------------------------
// Editing (the editor's steps; pure, so they are tested)

/** Add a point (trimmed; nothing for an empty one), before the items the format keeps last. */
export function addItem(items: PrepItem[], label: string, id: string): PrepItem[] {
  const text = oneLine(label).slice(0, LABEL_MAX);
  if (!text || items.length >= MAX_ITEMS) return items;
  const item: PrepItem = { id, label: text, role: "topic" };
  const at = closingStart(items);
  return [...items.slice(0, at), item, ...items.slice(at)];
}

/**
 * Where a new point goes: before the items that close the agenda (Övrigt, Mötets avslutande: the
 * trailing run of "other"/"procedural" items after the opening) and before "Övriga punkter".
 */
function closingStart(items: PrepItem[]): number {
  const firstBody = items.findIndex((i) => i.role !== "procedural");
  if (firstBody < 0) return items.length;
  let at = items.length;
  while (at > firstBody && (items[at - 1].role === "other" || items[at - 1].role === "procedural")) at--;
  // The catch-all ("Övriga punkter", or the format's own "Övrigt" kept as a topic) stays after the new point.
  if (at > firstBody && items[at - 1].role === "topic" && (items[at - 1].label === OTHER_TOPICS || isOtherLabel(items[at - 1].label))) at--;
  return at;
}

/** A goal under "Mål att ta upp", added as a point ("Mål: …"); never twice. */
export function addGoal(items: PrepItem[], goal: { id: string; label: string }): PrepItem[] {
  if (items.some((i) => i.goalId === goal.id)) return items;
  const added = addItem(items, goal.label, `goal:${goal.id}`);
  return added.map((i) => (i.id === `goal:${goal.id}` ? { ...i, goalId: goal.id } : i));
}

export function moveItem(items: PrepItem[], id: string, dir: -1 | 1): PrepItem[] {
  const at = items.findIndex((i) => i.id === id);
  const to = at + dir;
  if (at < 0 || to < 0 || to >= items.length) return items;
  const out = [...items];
  [out[at], out[to]] = [out[to], out[at]];
  return out;
}

/** Remove a point. "Från förra veckan" stays: it is where last meeting's open tasks land. */
export function removeItem(items: PrepItem[], id: string): PrepItem[] {
  return items.filter((i) => i.id !== id || i.role === "followup");
}

export function renameItem(items: PrepItem[], id: string, label: string): PrepItem[] {
  return items.map((i) => (i.id === id && i.role !== "followup" ? { ...i, label: label.slice(0, LABEL_MAX) } : i));
}

export function setNote(items: PrepItem[], id: string, note: string): PrepItem[] {
  return items.map((i) => {
    if (i.id !== id) return i;
    const { note: _old, ...rest } = i;
    const text = note.slice(0, NOTE_MAX);
    return text ? { ...rest, note: text } : rest;
  });
}

/** A point typed but never added ("Lägg till" not pressed) still goes on the agenda. */
export function withPending(items: PrepItem[], pending: string, id: string): PrepItem[] {
  return pending.trim() ? addItem(items, pending, id) : items;
}
