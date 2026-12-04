import type { NotesItem } from "@/lib/notes/schema";

// A note that only repeats a task, a decision or (v1) the "now" line adds nothing: the prompt says
// so, but the model does not always follow it (audit 2026-12-04). This is the deterministic check
// behind that rule (pure). It measures how much of the NOTE is contained in the other line, not
// Jaccard: tasks and decisions are usually longer than the note that repeats them.

/** Share of a note's words found in the other line from which it counts as a repeat. */
export const DUPLICATE_SHARE = 0.75;
/** Notes shorter than this (in content words) are never judged: too little to tell. */
const MIN_WORDS = 2;
/** Word stems are cut to this length, so "lokalen"/"lokal" or "booked"/"booking" meet. */
const STEM = 5;

const STOP = new Set(
  (
    "och att det som en ett är på för med till av den de om har inte vi jag ska kan var men så eller " +
    "the a an and or of to in on for with is are be was it this that we i will at by from as"
  ).split(" "),
);

/** Content words of a line: lower case, letters/digits (Unicode, å/ä/ö), stop words out, numbers whole. */
function words(text: string): { stems: Set<string>; numbers: Set<string> } {
  const tokens = text
    .normalize("NFC")
    .toLocaleLowerCase("sv")
    // "12 500" and "12,5" stay one number.
    .replace(/(\d)[\s .,](?=\d)/g, "$1")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
  const stems = new Set<string>();
  const numbers = new Set<string>();
  for (const t of tokens) {
    if (/^\p{N}+$/u.test(t)) numbers.add(t);
    else if (t.length >= 2 && !STOP.has(t)) stems.add(t.slice(0, STEM));
  }
  return { stems, numbers };
}

/**
 * Whether `note` mostly repeats `other`: at least DUPLICATE_SHARE of the note's content words are in
 * `other`, and every number in the note is in it too (a different figure is new information).
 */
export function repeats(note: string, other: string): boolean {
  const a = words(note);
  const b = words(other);
  for (const n of a.numbers) if (!b.numbers.has(n)) return false;
  const size = a.stems.size + a.numbers.size;
  if (a.stems.size < MIN_WORDS) return false;
  let shared = a.numbers.size;
  for (const s of a.stems) if (b.stems.has(s)) shared++;
  return shared / size >= DUPLICATE_SHARE;
}

/** Sections a note is compared with; "now" only where the "now" line is in the document (v1). */
export function repeatTargets(items: NotesItem[], withNow: boolean): NotesItem[] {
  return items.filter((i) => i.section === "action" || i.section === "decision" || (withNow && i.section === "now"));
}

/** The item a note repeats, if any. */
export function repeatedBy(note: Pick<NotesItem, "text" | "id">, targets: NotesItem[]): NotesItem | undefined {
  return targets.find((t) => t.id !== note.id && repeats(note.text, t.text));
}
