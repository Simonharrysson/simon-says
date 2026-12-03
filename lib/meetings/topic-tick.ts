import type { NoteItemRow } from "@/lib/db/types";
import { expandCopies } from "@/lib/docs/format-render";
import { localDate } from "@/lib/docs/create";
import { attendeesItem } from "@/lib/docs/topic-render";
import { ENKEL } from "@/lib/formats/standard";
import type { NotesItem } from "@/lib/notes/schema";
import { TOPIC_LABELS_KEY, isTopicKey, nextTopicLabels, storedTopicLabels, topicOutline, type Topic, type TopicOutlineItem } from "@/lib/notes/topics";

// The tick's share of a topic Doc (Standard, lib/notes/topics.ts), kept apart from tick.ts so the
// glue there stays a few lines. Pure, except `saveTopicOutline` (its DB write is injected).

/** The topics a render knows: the Doc's (its heading text is the label), then the engine's new ones. */
export function knownTopics(doc: Topic[], engine: Topic[] | undefined): Topic[] {
  const out = [...doc];
  for (const t of engine ?? []) if (!out.some((d) => d.key === t.key)) out.push(t);
  return out.sort((a, b) => Number(a.key.slice(3)) - Number(b.key.slice(3)));
}

/**
 * `section_ranges` after a topic render, or null when unchanged: the headings written this batch
 * (`newTopics`), and every live heading's last label (`topic_labels`), so a heading a person
 * deletes later is still known by name and never written again.
 */
export function topicRangesAfterRender(
  sectionRanges: Record<string, unknown> | null | undefined,
  written: { key: string; name: string }[],
  topics: Topic[],
): Record<string, unknown> | null {
  const stored = sectionRanges ?? {};
  const writtenKeys = new Set(written.map((w) => w.key));
  const labels = nextTopicLabels(
    storedTopicLabels(stored),
    topics.filter((t) => writtenKeys.has(t.key) || (isTopicKey(t.key) && typeof stored[t.key] === "string")),
  );
  if (!written.length && !labels) return null;
  return { ...stored, ...Object.fromEntries(written.map((w) => [w.key, w.name])), ...(labels ? { [TOPIC_LABELS_KEY]: labels } : {}) };
}

/**
 * What a topic Doc renders: Claude's items minus any a person locked or deleted since, plus the
 * locked ones, the Närvarande line (unless a person took it), then the "Att göra" copies.
 */
export function topicDesired(
  items: NotesItem[],
  diff: { locked: NotesItem[]; deletedIds: string[]; rows: NoteItemRow[] },
): NotesItem[] {
  const off = new Set([...diff.locked.map((i) => i.id), ...diff.deletedIds]);
  const mine = [...items.filter((i) => !off.has(i.id)), ...diff.locked];
  const attendees = attendeesItem(mine);
  return expandCopies([...mine, ...(attendees && !off.has(attendees.id) ? [attendees] : [])], diff.rows, ENKEL);
}

/** Our own lines in the notes tab (rendered rows and topic headings): never shown to Claude as a person's text. */
export function topicOwnLines(rows: NoteItemRow[], topics: Topic[]): string[] {
  return [
    ...rows.filter((r) => !r.locked && !r.deleted_by_human && r.last_rendered_text).map((r) => r.last_rendered_text!),
    ...topics.filter((t) => !t.gone && t.label).map((t) => t.label),
  ];
}

/** A topic Doc's header line: the meeting's date in front ("2026-12-03 · LIVE · uppdaterad 18:05"). */
export const topicHeader = (startedAt: string, header: string) => `${localDate(new Date(startedAt))} · ${header}`;

/** The column is not there yet (0091 not applied): said once per process, not every tick. */
let outlineColumnMissing = false;

/**
 * Store `meetings.agenda_outline` (0091, PR #114) when it changed: the app's document headings.
 * Never fails the tick: before 0091 the column is missing and only the app's view waits (the Doc
 * is unaffected). The labels are never logged.
 */
export async function saveTopicOutline(
  meeting: { id: string; agenda_outline?: unknown },
  topics: Topic[],
  rows: NoteItemRow[],
  write: (outline: TopicOutlineItem[]) => PromiseLike<{ error: { message: string; code?: string } | null }>,
): Promise<void> {
  if (outlineColumnMissing) return;
  const outline = topicOutline(topics, rows);
  if (JSON.stringify(outline) === JSON.stringify(meeting.agenda_outline ?? [])) return;
  try {
    const { error } = await write(outline);
    if (error && (error.code === "PGRST204" || error.code === "42703")) {
      outlineColumnMissing = true;
      console.warn("topic outline: meetings.agenda_outline missing (0091 not applied); the app's headings wait");
      return;
    }
    if (error) throw new Error(error.message);
    meeting.agenda_outline = outline;
  } catch (err) {
    console.error(`tick ${meeting.id}: topic outline not saved: ${(err as Error).message}`.slice(0, 200));
  }
}
