import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import { planFormatRender } from "@/lib/docs/format-render";
import { itemSpan, planRender, renderedRows, toNotesItem, type NotesTab, type RenderPlan } from "@/lib/docs/notes";
import type { DocsRequest } from "@/lib/google/docs";
import type { FormatProfile } from "@/lib/formats/schema";

// A person's app edit, written into the meeting's Google Doc by the same writer the notes engine
// uses (planFormatRender / planRender), so the app and the Doc never disagree (PR A; the Doc stays
// until PR D). Pure: from one read of the notes tab.
// Only the edited lines are the writer's to touch: every other row is handed to it as locked (it
// never changes, moves or removes a locked line, and still sees our own lines when it scans the
// agenda). An edited line that is locked already (a person's line) is handed over as ours with its
// current paragraph as "what we last wrote", so the writer may replace it; a line whose range no
// longer covers its paragraph (typing at its edge in the Doc) can't be written: the edit is refused.

export interface DocEditPlan {
  requests: DocsRequest[];
  /** The edited rows as they are now in the Doc (range, last_rendered_text), still marked as edits. */
  rows: NoteItemRow[];
}

export type DocEditResult = { ok: true; plan: DocEditPlan } | { ok: false; error: "doc_line_not_ours" };

export interface DocEditOpts {
  /** Format layout: the profile and the owner labels, as the tick renders them. */
  format?: { profile: FormatProfile; ownerLabel(owner: string): string };
}

export function planDocEdit(meeting: MeetingRow, tab: NotesTab, rows: NoteItemRow[], before: NoteItemRow[], after: NoteItemRow[], opts: DocEditOpts): DocEditResult {
  const ids = new Set(after.map((r) => r.id));
  const beforeById = new Map(before.map((r) => [r.id, r]));
  // The writer's view: our targets as unlocked rows exactly as they stand in the Doc, every other row locked.
  const virtual: NoteItemRow[] = [];
  for (const r of rows) {
    if (!ids.has(r.id)) {
      virtual.push({ ...r, locked: true });
      continue;
    }
    const cur = beforeById.get(r.id) ?? r;
    if (cur.range_name && !cur.deleted_by_human) {
      const span = itemSpan(tab, cur.range_name);
      // Gone from the Doc, or its range no longer covers its line: not ours to write.
      if (!span || span.ambiguous || span.suggested || span.rangeText !== span.paraText) return { ok: false, error: "doc_line_not_ours" };
      virtual.push({ ...cur, locked: false, last_rendered_text: span.paraText });
    } else virtual.push({ ...cur, locked: false });
  }
  const desired = after.filter((r) => !r.deleted_by_human).map((r) => toNotesItem({ ...r, locked: false }));
  const plan: RenderPlan =
    meeting.layout === "format" && opts.format
      ? planFormatRender(meeting, tab, virtual, desired, { profile: opts.format.profile, ownerLabel: opts.format.ownerLabel })
      : planRender(meeting, tab, virtual, desired);
  // Every edited line that was in the Doc must be written (or removed); a new one must be placed.
  for (const r of after) {
    const was = beforeById.get(r.id);
    if (r.deleted_by_human) {
      if (was?.range_name && !plan.removed.has(r.id)) return { ok: false, error: "doc_line_not_ours" };
    } else if (!plan.applied.has(r.id)) return { ok: false, error: "doc_line_not_ours" };
  }
  const rendered = new Map(renderedRows(meeting.id, virtual, desired, plan).map((r) => [r.id, r]));
  const out = after.map((r) => {
    if (r.deleted_by_human) return { ...r, range_name: null };
    const w = rendered.get(r.id)!;
    // The writer's bookkeeping (range, line, position), our edit's fields and lock.
    return { ...r, range_name: w.range_name, last_rendered_text: w.last_rendered_text, position: was(r) ? r.position : w.position };
  });
  return { ok: true, plan: { requests: plan.requests, rows: out } };

  function was(r: NoteItemRow) {
    return beforeById.has(r.id);
  }
}
