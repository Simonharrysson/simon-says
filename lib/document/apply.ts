import type { ItemRole, NoteItemRow, NoteSection } from "@/lib/db/types";
import { kindOfSection } from "@/lib/db/types";
import { isLegacyCheckinRole } from "@/lib/meetings/legacy-checkin";
import { isCopy } from "@/lib/meetings/summary";
import { lineKind, shownRow, type LineKind } from "./model";
import { newLineId, shortDue, type LineOp, type LineOpError } from "./ops";

// What one line op does to the stored rows (pure): the rows to write, each marked as a person's
// edit (locked, edited_at, edited_by: the notes engine and the tick's save never overwrite it,
// lib/docs/notes.ts diffHumanEdits and 0091 save_note_rows). A task and its tasks-section copy
// ("<id>-t", copy_of) change together, so the agenda item and "Vad ska vi göra till nästa gång?"
// never disagree. A deleted line is kept as deleted_by_human (never re-added by the engine).

export interface ApplyCtx {
  meetingId: string;
  userId: string;
  now: string;
  /** The org's people (owner: only one of them). */
  people: { id: string; name: string }[];
  /** Agenda keys a line may be added under (`ag-<n>`), with their roles. */
  anchors: Record<string, ItemRole | undefined>;
  /** The meeting writes a tasks section ("<id>-t" copies). */
  tasksSection: boolean;
  /** The format layout (agenda anchors); else v1 / no Doc: lines go by section. */
  format: boolean;
  /** Agenda Testmöte: owners are fictional (no people ids stored, Ruling 38). */
  testPeople?: boolean;
  /** New ids (tests pass a fixed one). */
  newId?: () => string;
}

export type ApplyResult =
  | {
      ok: true;
      /** The rows as they are now (before), by id: the Doc write needs what was there. */
      before: NoteItemRow[];
      /** The rows to store, edited (a deleted one with deleted_by_human). */
      after: NoteItemRow[];
      /** The new line's id (add). */
      id?: string;
    }
  | { ok: false; error: LineOpError };

const SECTION: Record<LineKind, NoteSection> = { fact: "note", decision: "decision", task: "action" };

export { newLineId };

/** The task and its copy (either way round), in that order; one row for anything else. */
function family(rows: NoteItemRow[], row: NoteItemRow): NoteItemRow[] {
  if (lineKind(row) !== "task") return [row];
  const primaryId = isCopy(row) ? (row.copy_of ?? row.id.slice(0, -2)) : row.id;
  const primary = rows.find((r) => r.id === primaryId && !r.deleted_by_human);
  const copies = rows.filter((r) => !r.deleted_by_human && r.id !== primaryId && isCopy(r) && (r.copy_of ?? r.id.slice(0, -2)) === primaryId);
  return [...(primary ? [primary] : []), ...copies].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
}

export function applyLineOp(rows: NoteItemRow[], op: LineOp, ctx: ApplyCtx): ApplyResult {
  const mark = (r: NoteItemRow): NoteItemRow => ({ ...r, locked: true, edited_at: ctx.now, edited_by: ctx.userId });
  const roles = Object.fromEntries(Object.entries(ctx.anchors).filter(([, v]) => v)) as Record<string, ItemRole>;

  if (op.op === "add") {
    if (op.anchor.startsWith("ag-")) {
      if (!ctx.format || !(op.anchor in ctx.anchors) || isLegacyCheckinRole(ctx.anchors[op.anchor])) return { ok: false, error: "not_found" };
    }
    const section = SECTION[op.kind];
    const id = op.id ?? (ctx.newId ?? newLineId)();
    const had = rows.find((r) => r.id === id || r.id === `${id}-t`);
    if (had) {
      // The same add again (a retry after a lost answer): already there, nothing to do. Anything
      // else under that id is not this line.
      const same = had.id === id && !had.deleted_by_human && had.section === section && had.text === op.text;
      return same ? { ok: true, before: [], after: [], id } : { ok: false, error: "bad_request" };
    }
    const position = Math.max(-1, ...rows.filter((r) => r.section === section).map((r) => r.position)) + 1;
    const base: NoteItemRow = {
      meeting_id: ctx.meetingId,
      id,
      section,
      text: op.text,
      owner: null,
      due: null,
      locked: true,
      deleted_by_human: false,
      last_rendered_text: null,
      range_name: null,
      position,
      kind: kindOfSection(section),
      // v1 and docless meetings place lines by section; the model groups them the same way.
      anchor: ctx.format ? op.anchor : null,
      done: false,
      copy_of: null,
    };
    const out = [mark(base)];
    // A task under an agenda item also goes into the tasks section, as the notes engine's do.
    if (ctx.format && ctx.tasksSection && op.kind === "task" && op.anchor.startsWith("ag-")) {
      out.push(mark({ ...base, id: `${id}-t`, anchor: "tasks", copy_of: id, position: position + 1 }));
    }
    return { ok: true, before: [], after: out, id };
  }

  const row = rows.find((r) => r.id === op.id);
  // Deleted already (the same delete again): nothing to do.
  if (op.op === "delete" && row?.deleted_by_human) return { ok: true, before: [], after: [] };
  if (!row || !shownRow(row, roles)) return { ok: false, error: "not_found" };
  const kind = lineKind(row);
  const group = family(rows, row);

  switch (op.op) {
    case "text":
      return { ok: true, before: group, after: group.map((r) => mark({ ...r, text: op.text })) };
    case "delete":
      return { ok: true, before: group, after: group.map((r) => mark({ ...r, deleted_by_human: true })) };
    case "done":
      if (kind !== "task") return { ok: false, error: "bad_request" };
      // Who ticked it (0091 done_by): a later hint on the page; cleared with the tick.
      return { ok: true, before: group, after: group.map((r) => mark({ ...r, done: op.done, done_by: op.done ? ctx.userId : null })) };
    case "owner": {
      if (kind !== "task") return { ok: false, error: "bad_request" };
      const person = op.personId ? ctx.people.find((p) => p.id === op.personId) : null;
      if (op.personId && !person) return { ok: false, error: "bad_request" };
      const personId = person && !ctx.testPeople ? person.id : null;
      return { ok: true, before: group, after: group.map((r) => mark({ ...r, owner: person?.name ?? null, owner_person_id: personId })) };
    }
    case "due": {
      if (kind !== "task") return { ok: false, error: "bad_request" };
      return {
        ok: true,
        before: group,
        after: group.map((r) => mark({ ...r, due: op.date ? shortDue(op.date) : null, due_date: op.date })),
      };
    }
  }
}
