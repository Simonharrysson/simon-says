// The pure pieces of the notes writer (no Google client), so browser code such as the start-card
// preview (lib/meetings/start-preview.ts → lib/document/model.ts) can use them without pulling
// googleapis into the client bundle. lib/docs/notes.ts re-exports both.
import type { NoteItemRow } from "@/lib/db/types";
import type { NotesItem } from "@/lib/notes/schema";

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
