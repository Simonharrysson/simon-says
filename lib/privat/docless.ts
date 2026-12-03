import { renderedRows, toNotesItem } from "@/lib/docs/notes";
import type { NoteItemRow } from "@/lib/db/types";
import type { NotesItem } from "@/lib/notes/schema";

// A Privat recording without a Google Doc (0045: meetings.doc_id is null). The notes engine runs
// exactly as for a Doc (same prompt, same ops, same note_items rows), only the "render" is the
// database, and the stored rows are the current state the next tick starts from. A person edits
// these notes in the app (0091, lib/document): a line they changed or added is locked and one they
// deleted is deleted_by_human, exactly the Doc's human-edit rule, so the engine gets them as locked
// / deleted and never rewrites, removes or re-adds them. The Doc path (renderItems) is not touched.

/** The meeting has no Google Doc: notes live in note_items only. */
export function isDocless(m: { doc_id?: string | null }): boolean {
  return !m.doc_id;
}

/** What a tick reads instead of the notes tab: the stored rows are the notes. */
export function doclessState(rows: NoteItemRow[]): {
  revisionId: string;
  text: string;
  diff: { locked: NotesItem[]; deletedIds: string[]; rows: NoteItemRow[] };
  items: NotesItem[];
} {
  const open = rows.filter((r) => !r.deleted_by_human && !r.locked);
  return {
    revisionId: "db",
    // No human text: the rows are the whole state.
    text: "",
    diff: {
      locked: rows.filter((r) => r.locked && !r.deleted_by_human).map(toNotesItem),
      deletedIds: rows.filter((r) => r.deleted_by_human).map((r) => r.id),
      rows,
    },
    items: open.map(toNotesItem),
  };
}

/**
 * The rows to store after a tick: every desired item written, every other row of the engine's
 * dropped. A person's rows (locked, or deleted by them) are kept exactly as they are.
 */
export function doclessRows(meetingId: string, rows: NoteItemRow[], desired: NotesItem[]): NoteItemRow[] {
  const human = new Set(rows.filter((r) => r.locked || r.deleted_by_human).map((r) => r.id));
  const wanted = new Set(desired.map((i) => i.id).filter((id) => !human.has(id)));
  return renderedRows(meetingId, rows, desired.filter((i) => !human.has(i.id)), {
    applied: wanted,
    removed: new Set(rows.filter((r) => !wanted.has(r.id) && !human.has(r.id)).map((r) => r.id)),
  });
}
