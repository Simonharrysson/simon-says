import { describe, expect, it } from "vitest";
import type { NoteItemRow } from "@/lib/db/types";
import { expandCopies, planFormatRender } from "@/lib/docs/format-render";
import { currentItems, diffHumanEdits, renderedRows } from "@/lib/docs/notes";
import { parseNotesTab } from "@/lib/docs/tab";
import { VECKOMOTE } from "@/lib/formats/standard";
import type { NotesItem } from "@/lib/notes/schema";
import { doclessRows, doclessState } from "@/lib/privat/docless";
import { TAB } from "@/test/docsim";
import { anchoredDoc, applyDoc, fmtMeeting, linesOf, renderInto } from "@/test/formatdoc";
import { applyLineOp, type ApplyCtx } from "./apply";
import { planDocEdit } from "./doc-write";
import { buildDocument, documentLines } from "./model";
import type { LineOp } from "./ops";

// A person's app edit goes into the Doc through the notes writer, and from then on the notes
// engine never rewrites or removes that line (fictional data only).

const ID = "22222222-2222-4222-8222-222222222222";
const people = [
  { id: "33333333-3333-4333-8333-333333333331", name: "Anna Berg", role: "Ordförande" },
  { id: "33333333-3333-4333-8333-333333333332", name: "Erik Lund", role: null },
];
const ownerLabel = (o: string) => people.find((p) => p.name === o)?.role ?? o;
const format = { profile: VECKOMOTE, ownerLabel };

const items: NotesItem[] = [
  { id: "n1", section: "note", text: "38 anmälda, 30 platser", anchor: "ag-4" },
  { id: "n2", section: "decision", text: "Hackathon 14 februari", anchor: "ag-4" },
  { id: "n3", section: "action", text: "Boka lokal", owner: "Anna Berg", due: "fredag", anchor: "ag-4" },
  { id: "n5", section: "decision", text: "Budget 8 000 kr", anchor: "ag-5" },
];

function setup() {
  const { doc, plan } = anchoredDoc(ID);
  const meeting = fmtMeeting(ID, plan);
  const r = renderInto(doc, meeting, [], expandCopies(items, [], VECKOMOTE), { ownerLabel });
  return { doc, meeting, rows: r.rows };
}

const ctx = (over: Partial<ApplyCtx> = {}): ApplyCtx => ({
  meetingId: ID,
  userId: "u1",
  now: "2026-11-25T17:30:00.000Z",
  people,
  anchors: { "ag-1": "procedural", "ag-2": "checkin" as unknown as "topic", "ag-3": "followup", "ag-4": "topic", "ag-5": "topic", "ag-6": "other" },
  tasksSection: true,
  format: true,
  newId: () => "pnew1",
  ...over,
});

/** One app edit: rows → Doc (applied) → stored rows. */
function edit(state: ReturnType<typeof setup>, op: LineOp, over: Partial<ApplyCtx> = {}) {
  const a = applyLineOp(state.rows, op, ctx(over));
  if (!a.ok) throw new Error(a.error);
  const tab = parseNotesTab(state.doc, TAB);
  const res = planDocEdit(state.meeting, tab, state.rows, a.before, a.after, { format });
  if (!res.ok) throw new Error(res.error);
  applyDoc(state.doc, res.plan.requests);
  const byId = new Map(res.plan.rows.map((r) => [r.id, r]));
  state.rows = [...state.rows.map((r) => byId.get(r.id) ?? r), ...res.plan.rows.filter((r) => !state.rows.some((x) => x.id === r.id))];
  return res.plan;
}

/** One engine render as the tick does it: read the Doc, diff, Claude's items (changed), render. */
function engineTick(state: ReturnType<typeof setup>, claude: NotesItem[]) {
  const tab = parseNotesTab(state.doc, TAB);
  const diff = diffHumanEdits(state.rows, currentItems(tab, state.rows));
  const off = new Set([...diff.locked.map((i) => i.id), ...diff.deletedIds]);
  const desired = expandCopies([...claude.filter((i) => !off.has(i.id)), ...diff.locked], diff.rows, VECKOMOTE);
  const plan = planFormatRender(state.meeting, tab, diff.rows, desired, { profile: VECKOMOTE, ownerLabel });
  applyDoc(state.doc, plan.requests);
  state.rows = renderedRows(ID, diff.rows, desired, plan);
}

describe("planDocEdit: app edits reach the Doc through the notes writer", () => {
  it("new words for a decision: the Doc line is rewritten (✓, bold) and the row is a person's", () => {
    const s = setup();
    edit(s, { op: "text", id: "n2", text: "Hackathon 14 mars i Kårallen" });
    expect(linesOf(s.doc)).toContain("✓ Hackathon 14 mars i Kårallen.");
    expect(linesOf(s.doc)).not.toContain("✓ Hackathon 14 februari.");
    const row = s.rows.find((r) => r.id === "n2")!;
    expect(row).toMatchObject({ text: "Hackathon 14 mars i Kårallen", locked: true, edited_at: "2026-11-25T17:30:00.000Z", edited_by: "u1", last_rendered_text: "✓ Hackathon 14 mars i Kårallen." });
  });

  it("a task's owner, due and done change the line under the item and its copy in the tasks section", () => {
    const s = setup();
    edit(s, { op: "owner", id: "n3", personId: people[1].id });
    edit(s, { op: "due", id: "n3", date: "2026-12-05" });
    edit(s, { op: "done", id: "n3-t", done: true });
    const lines = linesOf(s.doc);
    expect(lines.filter((l) => l === "☐ Erik Lund: Boka lokal (5 dec). ✓ klart")).toHaveLength(2);
    for (const id of ["n3", "n3-t"]) expect(s.rows.find((r) => r.id === id)).toMatchObject({ owner: "Erik Lund", owner_person_id: people[1].id, due: "5 dec", due_date: "2026-12-05", done: true, locked: true });
  });

  it("a new fact, decision and task under an item land in the Doc in the writer's order (facts → ✓ → ☐), the task also in the tasks section", () => {
    const s = setup();
    let n = 0;
    const next = () => `pnew${++n}`;
    edit(s, { op: "add", anchor: "ag-5", kind: "task", text: "Skicka fakturan" }, { newId: next });
    edit(s, { op: "add", anchor: "ag-5", kind: "fact", text: "Kassan: 12 400 kr" }, { newId: next });
    const lines = linesOf(s.doc);
    const at = (t: string) => lines.indexOf(t);
    expect(at("– Kassan: 12 400 kr.")).toBeGreaterThan(-1);
    expect(at("– Kassan: 12 400 kr.")).toBeLessThan(at("✓ Budget 8 000 kr."));
    expect(at("✓ Budget 8 000 kr.")).toBeLessThan(at("☐ Skicka fakturan."));
    expect(lines.filter((l) => l === "☐ Skicka fakturan.")).toHaveLength(2);
    // The app shows exactly that structure.
    const model = buildDocument({ meeting: s.meeting, rows: s.rows, profile: VECKOMOTE, people });
    expect(model.groups.find((g) => g.key === "ag-5")!.lines.map((l) => l.text)).toEqual(["Kassan: 12 400 kr", "Budget 8 000 kr", "Skicka fakturan"]);
    expect(model.tasks!.lines.map((l) => l.id)).toContain("pnew1-t");
  });

  it("delete: the paragraph goes, the row stays as deleted by a person", () => {
    const s = setup();
    edit(s, { op: "delete", id: "n1" });
    expect(linesOf(s.doc)).not.toContain("– 38 anmälda, 30 platser.");
    expect(s.rows.find((r) => r.id === "n1")).toMatchObject({ deleted_by_human: true, locked: true });
  });

  it("a line a person edited in the Doc can be changed in the app (their paragraph is replaced whole)", () => {
    const s = setup();
    const tab = parseNotesTab(s.doc, TAB);
    const span = tab.ranges.get(`ss-${ID}-n5`)![0][0];
    // A person types in the middle of the line in the Doc; the next tick locks it.
    applyDoc(s.doc, [{ insertText: { text: " (preliminärt)", location: { tabId: TAB, index: span.end - 1 } } }]);
    engineTick(s, items);
    expect(s.rows.find((r) => r.id === "n5")).toMatchObject({ locked: true, text: "✓ Budget 8 000 kr (preliminärt)." });
    edit(s, { op: "text", id: "n5", text: "Budget 9 000 kr" });
    expect(linesOf(s.doc)).toContain("✓ Budget 9 000 kr.");
    expect(linesOf(s.doc).some((l) => l.includes("preliminärt"))).toBe(false);
  });

  it("a line whose range no longer covers its paragraph is refused, nothing written", () => {
    const s = setup();
    const tab = parseNotesTab(s.doc, TAB);
    const span = tab.ranges.get(`ss-${ID}-n2`)![0][0];
    // Typing at the range's very end lands outside it.
    applyDoc(s.doc, [{ insertText: { text: "!", location: { tabId: TAB, index: span.end } } }]);
    const a = applyLineOp(s.rows, { op: "text", id: "n2", text: "Nytt" }, ctx());
    if (!a.ok) throw new Error(a.error);
    expect(planDocEdit(s.meeting, parseNotesTab(s.doc, TAB), s.rows, a.before, a.after, { format })).toEqual({ ok: false, error: "doc_line_not_ours" });
  });
});

describe("the human-edit lock: the engine never rewrites or deletes a person's app edit", () => {
  it("Doc layout: Claude rewording, re-owning or dropping the line changes nothing; owner and due survive the next read", () => {
    const s = setup();
    edit(s, { op: "text", id: "n3", text: "Boka Kårallen" });
    edit(s, { op: "owner", id: "n3", personId: people[1].id });
    const before = linesOf(s.doc);
    // Claude rewrites n3 and n2, and leaves n1 out (would delete it).
    engineTick(s, [
      { id: "n2", section: "decision", text: "Hackathon i april", anchor: "ag-4" },
      { id: "n3", section: "action", text: "Boka en annan lokal", owner: "Anna Berg", anchor: "ag-4" },
      { id: "n5", section: "decision", text: "Budget 8 000 kr", anchor: "ag-5" },
    ]);
    const after = linesOf(s.doc);
    expect(after.filter((l) => l === "☐ Erik Lund: Boka Kårallen (fredag).")).toHaveLength(2);
    expect(after).toContain("✓ Hackathon i april.");
    expect(after.some((l) => l.includes("Boka en annan lokal"))).toBe(false);
    expect(before.filter((l) => l.startsWith("☐ Erik Lund")).length).toBe(2);
    expect(s.rows.find((r) => r.id === "n3")).toMatchObject({ text: "Boka Kårallen", owner: "Erik Lund", locked: true, edited_by: "u1" });
    const line = documentLines(buildDocument({ meeting: s.meeting, rows: s.rows, profile: VECKOMOTE, people })).find((l) => l.id === "n3")!;
    expect(line).toMatchObject({ owner: "Erik Lund", due: "fredag", edited: true });
  });

  it("an app-added line is never removed by the engine (it is not in Claude's items)", () => {
    const s = setup();
    edit(s, { op: "add", anchor: "ag-4", kind: "fact", text: "Mat från Kårallen" });
    engineTick(s, items);
    // Under an item with sub-points the line joins them (no "– ", the writer's (b) rule).
    expect(linesOf(s.doc)).toContain("Mat från Kårallen.");
    expect(s.rows.find((r) => r.id === "pnew1")).toMatchObject({ locked: true, deleted_by_human: false });
  });

  it("a person editing the same line in the Doc afterwards wins (last write wins per line)", () => {
    const s = setup();
    edit(s, { op: "text", id: "n2", text: "Hackathon 14 mars" });
    const span = parseNotesTab(s.doc, TAB).ranges.get(`ss-${ID}-n2`)![0][0];
    applyDoc(s.doc, [{ insertText: { text: " (om lokalen finns)", location: { tabId: TAB, index: span.end - 1 } } }]);
    engineTick(s, items);
    expect(s.rows.find((r) => r.id === "n2")).toMatchObject({ locked: true, text: "✓ Hackathon 14 mars (om lokalen finns)." });
  });

  it("no Doc: locked and deleted rows reach the engine as such and are stored untouched", () => {
    const base = { meeting_id: ID, owner: null, due: null, deleted_by_human: false, last_rendered_text: null, range_name: null, position: 0 };
    const rows: NoteItemRow[] = [
      { ...base, id: "n1", section: "decision", text: "Ny logga", locked: true, edited_at: "2026-11-25T17:30:00Z", edited_by: "u1" },
      { ...base, id: "n2", section: "note", text: "Gammal rad", locked: true, deleted_by_human: true, edited_at: "2026-11-25T17:31:00Z" },
      { ...base, id: "n3", section: "note", text: "Claudes rad", locked: false },
      { ...base, id: "pabc", section: "action", text: "Beställ tröjor", locked: true, edited_at: "2026-11-25T17:32:00Z" },
    ];
    const st = doclessState(rows);
    expect(st.items.map((i) => i.id)).toEqual(["n3"]);
    expect(st.diff.locked.map((i) => i.id)).toEqual(["n1", "pabc"]);
    expect(st.diff.deletedIds).toEqual(["n2"]);
    // Claude rewrites n1 (ignored: locked), drops n3 and pabc, re-adds n2 (ignored: deleted).
    const claude: NotesItem[] = [
      { id: "n1", section: "decision", text: "Annan logga" },
      { id: "n2", section: "note", text: "Gammal rad igen" },
    ];
    const off = new Set([...st.diff.locked.map((i) => i.id), ...st.diff.deletedIds]);
    const saved = doclessRows(ID, st.diff.rows, [...claude.filter((i) => !off.has(i.id)), ...st.diff.locked]);
    expect(saved.find((r) => r.id === "n1")).toMatchObject({ text: "Ny logga", locked: true, edited_by: "u1" });
    expect(saved.find((r) => r.id === "n2")).toMatchObject({ deleted_by_human: true });
    expect(saved.find((r) => r.id === "pabc")).toMatchObject({ text: "Beställ tröjor", locked: true });
    expect(saved.find((r) => r.id === "n3")).toBeUndefined();
  });
});
