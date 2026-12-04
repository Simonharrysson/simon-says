import { normLabel } from "@/lib/agenda/scan";
import { isCheckinLabel } from "./legacy-checkin";
import { isRealTopic, MEETING_TITLE_MAX } from "./title";

// A meeting card on the org page's Möten tab: the title, who was there and at most three
// takeaways. Pure; the server-only loader (lib/meetings/cards.ts) decides what each viewer may
// see and passes only that in. Only the finished card shape ever reaches the browser.
//
// Order (one place, so every card agrees):
// - the title is always the meeting's own (lib/meetings/title.ts), never the AI summary's;
// - with the AI summary (0085; only for a viewer who may read the transcript): its
//   decisions, then its gist, then the first point of each discussed topic, then (only to fill up
//   to three) its tasks;
// - without it: the notes' decisions, then a protocol's own summary line (imports), then its
//   reports (imports), then (only to fill up) the notes' tasks, short ("Erik: Boka lokalen").
// Lines are one line each, cut at TAKEAWAY_MAX characters; the same line twice shows once.

export const MAX_TAKEAWAYS = 3;
/** Longest takeaway line shown (the card clamps it to one or two lines as well). */
export const TAKEAWAY_MAX = 140;
/** Names shown on the card before "+N". */
export const ATTENDEES_SHOWN = 3;

export type TakeawayKind = "decision" | "gist" | "point" | "report" | "task";

export interface Takeaway {
  kind: TakeawayKind;
  text: string;
}

/** What the card shows: the only thing that leaves the server. */
export interface MeetingCardContent {
  /** null: the card's date is its title. */
  title: string | null;
  takeaways: Takeaway[];
  /** Everyone named as present (the card shows ATTENDEES_SHOWN and "+N"). */
  attendees: string[];
}

/** An imported protocol (0032) as a card: no meeting page, so it is not a link. */
export interface ImportedCard extends MeetingCardContent {
  /** The protocol's id. */
  id: string;
  /** YYYY-MM-DD. */
  date: string;
}

/** The Möten tab's cards for one viewer (lib/meetings/cards.ts). */
export type MeetingCards =
  | { ok: true; cards: Record<string, MeetingCardContent>; imported: ImportedCard[] }
  /** The notes could not be read: the list shows dates and titles only, and says so. */
  | { ok: false };

/** The transcript-derived parts of a stored AI summary (StoredSummary), only for a viewer with access. */
export interface AiCardSource {
  gist: string;
  decisions: string[];
  topics: { name: string; bullets: string[] }[];
  /** Taltid's speakers (named voices only). */
  talk: { name: string; others?: true }[];
  /** Its tasks, to fill up when there are fewer than three outcomes. */
  tasks?: { text: string; owner: string | null }[];
}

export interface CardSource {
  /** Only when the viewer passed the transcript check (transcript_visible, 0069). */
  ai?: AiCardSource | null;
  /** The title the app already shows (lib/meetings/title.ts), or an import's subject and topics. */
  notesTitle: string | null;
  decisions: string[];
  tasks: { text: string; owner?: string | null }[];
  /** Närvarande rows as written (one name or a typed list each). */
  attendees: string[];
  /** An imported protocol's own summary line, when it has one. */
  summaryLine?: string | null;
  /** An imported protocol's reports (one-line status notes). */
  reports?: string[];
  /** The UI language (kept for callers; a task reads "Erik: …" in both). */
  locale?: "sv" | "en";
}

/** One line: no control characters, collapsed spaces, cut at `max` with "…". "" → null. */
export function oneLine(raw: unknown, max = TAKEAWAY_MAX): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = raw.normalize("NFC").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return null;
  // Cut by code points (never half an emoji or a surrogate pair).
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : t;
}

const norm = (s: string) => s.toLocaleLowerCase("sv").replace(/[.!…\s]+$/g, "").trim();

/**
 * A task as a short line: "Erik: Boka lokalen före fredag" (the owner's first name, capitalised,
 * then the task as written). Never conjugated: a guessed present tense reads wrong ("görar",
 * "skrivar") far too often. No owner: the task as written.
 */
export function shortTask(text: string, owner: string | null | undefined, locale: "sv" | "en" = "sv"): string {
  void locale;
  const first = oneLine(owner, 40)?.split(" ")[0];
  const what = text.trim();
  if (!first) return what;
  const who = first.charAt(0).toLocaleUpperCase("sv") + first.slice(1);
  return `${who}: ${what}`;
}

/**
 * At most MAX_TAKEAWAYS lines, outcomes first: decisions (✓), then the gist or the discussion
 * points; tasks only to fill up when there are fewer than three outcomes.
 */
export function pickTakeaways(src: CardSource): Takeaway[] {
  const out: Takeaway[] = [];
  const seen = new Set<string>();
  const add = (kind: TakeawayKind, raw: unknown) => {
    if (out.length >= MAX_TAKEAWAYS) return;
    const text = oneLine(raw);
    if (!text || seen.has(norm(text))) return;
    seen.add(norm(text));
    out.push({ kind, text });
  };
  const locale = src.locale ?? "sv";
  const ai = src.ai;
  if (ai) {
    for (const d of ai.decisions) add("decision", d);
    add("gist", ai.gist);
    // A Må-runda is never a takeaway (isCheckinTopic).
    for (const t of ai.topics) if (!isCheckinTopic(t.name)) add("point", t.bullets.find((b) => oneLine(b)) ?? t.name);
    if (out.length) for (const t of ai.tasks ?? []) add("task", shortTask(t.text, t.owner, locale));
  }
  // An AI summary that said nothing at all (too short a transcript): the notes, as for everyone else.
  if (out.length === 0) {
    for (const d of src.decisions) add("decision", d);
    add("gist", src.summaryLine);
    for (const r of src.reports ?? []) add("report", r);
    for (const t of src.tasks) add("task", shortTask(t.text, t.owner, locale));
  }
  return out;
}

/** "Anna, Erik och Sara" rows → names, in order, each once. */
export function splitAttendees(rows: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const part of row.split(/\s*(?:,|;|\/|&|\boch\b|\band\b)\s*/i)) {
      const name = oneLine(part.replace(/\s*\([^)]*\)\s*$/, ""), 60);
      if (!name || seen.has(name.toLocaleLowerCase("sv"))) continue;
      seen.add(name.toLocaleLowerCase("sv"));
      out.push(name);
    }
  }
  return out;
}

/** A Taltid speaker that is a label, not a name (S1-speaker_0). */
const unnamed = (name: string) => /^S\d+-/.test(name);

/** The card: title, takeaways and attendees (Närvarande; the speakers only with transcript access). */
export function meetingCard(src: CardSource): MeetingCardContent {
  const present = splitAttendees(src.attendees);
  const speakers = src.ai ? splitAttendees(src.ai.talk.filter((t) => !t.others && !unnamed(t.name)).map((t) => t.name)) : [];
  return {
    // The meeting's own title (lib/meetings/title.ts), for every viewer: never the AI summary's.
    title: src.notesTitle,
    takeaways: pickTakeaways(src),
    attendees: present.length ? present : speakers,
  };
}

/**
 * An imported protocol's card title: "Revelo – budget och SumUp", its stored subject (0083) or its
 * first two real topics alone, or null (the card shows the date). Fixed items (Godkänn dagordning,
 * Må-runda, Från förra veckan, Övrigt…: `isRealTopic`) never name a protocol.
 */
export function importTitle(subject: string | null | undefined, topics: string[], and: string): string | null {
  const names = [...new Set(topics.filter(isRealTopic).map((t) => oneLine(t, 60)).filter((t): t is string => Boolean(t)))].slice(0, 2);
  // An ordinary capitalised first word goes lower-case mid-title ("Budget" → "budget"); "SumUp", "IT-frågor" stay.
  const lower = (s: string) => (/^\p{Lu}\p{Ll}+(?:\s|$)/u.test(s) ? s.charAt(0).toLocaleLowerCase("sv") + s.slice(1) : s);
  const joined = names.length ? [names[0], ...names.slice(1).map(lower)].join(` ${and} `) : null;
  const subj = oneLine(subject, 60);
  if (subj && joined) return oneLine(`${subj} – ${lower(joined)}`, MEETING_TITLE_MAX);
  return oneLine(subj ?? joined, MEETING_TITLE_MAX);
}

/** A heading that names a Må-runda / check-in: nothing under it is shown on a card (lib/meetings/legacy-checkin.ts). */
export const isCheckinTopic = (topic: string | null | undefined): boolean => Boolean(topic && isCheckinLabel(normLabel(topic)));

/** A topic heading that marks a protocol's own summary ("Sammanfattning"). */
export const isSummaryTopic = (topic: string | null | undefined) => /^\s*(sammanfattning|summering|summary)\b/i.test(topic ?? "");
