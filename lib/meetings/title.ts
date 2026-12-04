import { normLabel } from "@/lib/agenda/scan";
import { cleanTitle, parseMeetingEvent } from "@/lib/calendar/events";
import type { ItemRole } from "@/lib/db/types";
import { isOtherLabel } from "@/lib/formats/skeleton";
import { isCheckinLabel } from "./legacy-checkin";

// A meeting's title: THE one title, the same for every viewer and everywhere it is shown (the Möten
// cards, the Nästa möte card, the meeting page and its download, Hem "Senaste mötena", both summary
// e-mails). Never the AI summary's (0085): one meeting, one title. Pure.
//
// Precedence (one place, so the list and anything else agree):
// 1. the title Claude gave in the final notes pass (meetings.title, 0048): descriptive, so recurring
//    meetings ("Lunchmöte" every week) each get their own;
// 2. the calendar event the meeting matched at start (meetings.calendar_event, 0046): the förening named it
//    (the only title before the final pass, so a meeting that has not happened yet shows this);
// 3. the agenda's first real topics (meetings.agenda_labels with role topic, 0028, that `isRealTopic`
//    passes): "Ekonomi och spelkväll";
// 4. nothing: the list shows the date as the main line (old meetings, no Claude call to backfill).

/** Longest stored title (the column checks 80). */
export const MEETING_TITLE_MAX = 80;
/** A generated title is 2–6 words; anything longer is cut at this many. */
const MAX_WORDS = 8;
/** Agenda topics joined into a fallback title. */
const TOPICS_IN_TITLE = 2;

/**
 * Claude's title from the final pass, made safe to store: one line, no control characters, no
 * surrounding quotes or trailing full stop, at most 8 words and 80 characters. "" or non-text → null.
 */
export function cleanMeetingTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // One line, no control characters (the calendar title rules), then our own trimming.
  let t = cleanTitle(raw)
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, "")
    .replace(/[.:;,]+$/, "")
    .trim();
  const words = t.split(" ");
  if (words.length > MAX_WORDS) t = words.slice(0, MAX_WORDS).join(" ");
  // Cut by code points (never half an emoji or a surrogate pair).
  const chars = Array.from(t);
  if (chars.length > MEETING_TITLE_MAX) t = `${chars.slice(0, MEETING_TITLE_MAX - 1).join("").trimEnd()}…`;
  return t ? t : null;
}

export interface TitleSource {
  title?: string | null;
  calendar_event?: unknown;
  agenda_labels?: Record<string, string> | null;
  agenda_roles?: Record<string, ItemRole> | null;
}

/**
 * The fixed items a label may be on its own (whole label only, after normLabel: no numbering, no
 * trailing ":" or "?"; also no trailing "." or "!"). A topic that merely contains these words
 * ("Uppföljning från senaste möte och rekrytering", "Val av ny kassör") is a real topic.
 */
const FIXED_LABEL =
  /^(?:godkänn(?:ande)? av dagordning(?:en)?|godkänn dagordning(?:en)?|mötets (?:öppnande|avslutande|avslutning)|avslutning|val av (?:mötes)?(?:justerare|justeringsperson(?:er)?|sekreterare)|föregående (?:mötes )?protokoll|från förra veckan|nästa möte)$/;

/**
 * A label that names a real topic, not a fixed item: never a whole-label formality (FIXED_LABEL),
 * the catch-all (Övrigt, Övriga frågor, Övriga punkter…: isOtherLabel) or a Må-runda / check-in
 * (any label that speaks of one: what was said there stays out of titles). Labels carry no role in
 * imported protocols and old meetings, so this reads the words. Pure.
 */
export function isRealTopic(label: unknown): label is string {
  if (typeof label !== "string" || !label.trim()) return false;
  const n = normLabel(label).replace(/[.!]+$/, "").trim();
  return !FIXED_LABEL.test(n) && !isCheckinLabel(n) && !isOtherLabel(label);
}

const agendaNumber = (key: string) => Number(/^ag-(\d+)$/.exec(key)?.[1] ?? Number.MAX_SAFE_INTEGER);

/** Lower-case a label's first letter when it is an ordinary word ("Spelkväll" → "spelkväll", "IT-frågor" stays). */
function midSentence(label: string): string {
  return /^\p{Lu}\p{Ll}/u.test(label) ? label.charAt(0).toLocaleLowerCase("sv") + label.slice(1) : label;
}

/**
 * "Ekonomi och spelkväll" from the agenda's first real topics (in agenda order), or null: then the
 * date is the main line. A fixed item (by its stored role, or by its words when there is none) never
 * names a meeting.
 */
export function agendaTitle(m: Pick<TitleSource, "agenda_labels" | "agenda_roles">, and: string): string | null {
  const topics = Object.entries(m.agenda_labels ?? {})
    .filter(([key, label]) => (m.agenda_roles?.[key] ?? "topic") === "topic" && isRealTopic(label))
    .sort(([a], [b]) => agendaNumber(a) - agendaNumber(b))
    .slice(0, TOPICS_IN_TITLE)
    .map(([, label]) => label.trim());
  if (!topics.length) return null;
  const [first, ...rest] = topics;
  const pair = [first, ...rest.map(midSentence)].join(` ${and} `);
  // Two long labels would be cut mid-phrase: then the first topic alone.
  const fits = (t: string) => t.split(" ").length <= MAX_WORDS && t.length <= MEETING_TITLE_MAX;
  return cleanMeetingTitle(fits(pair) ? pair : first);
}

/** The title the list shows, or null (then the date is the main line). `and`: the locale's "och"/"and". */
export function meetingTitle(m: TitleSource, and: string): string | null {
  // A title that speaks of the Må-runda is never shown (what was said there stays out of titles).
  const notes = cleanMeetingTitle(m.title);
  if (notes && !isCheckinLabel(normLabel(notes))) return notes;
  // The event's title as the förening wrote it (already one line and capped, parseMeetingEvent).
  const event = parseMeetingEvent(m.calendar_event)?.title;
  if (event) return event;
  return agendaTitle(m, and);
}

