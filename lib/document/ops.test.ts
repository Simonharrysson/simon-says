import { describe, expect, it } from "vitest";
import type { NoteItemRow } from "@/lib/db/types";
import { applyLineOp, newLineId } from "./apply";
import { MAX_LINE, parseLineOp, shortDue } from "./ops";

describe("parseLineOp", () => {
  it("accepts each op, cleaned", () => {
    expect(parseLineOp({ op: "text", id: "n3", text: "  Boka\nlokal " })).toEqual({ op: "text", id: "n3", text: "Boka lokal" });
    expect(parseLineOp({ op: "add", anchor: "ag-4", kind: "decision", text: "Ja" })).toEqual({ op: "add", anchor: "ag-4", kind: "decision", text: "Ja" });
    expect(parseLineOp({ op: "done", id: "n3-t", done: true })).toEqual({ op: "done", id: "n3-t", done: true });
    expect(parseLineOp({ op: "owner", id: "n3", personId: null })).toEqual({ op: "owner", id: "n3", personId: null });
    expect(parseLineOp({ op: "due", id: "n3", date: "2026-12-05" })).toEqual({ op: "due", id: "n3", date: "2026-12-05" });
    expect(parseLineOp({ op: "delete", id: "n3" })).toEqual({ op: "delete", id: "n3" });
  });
  it("refuses what is not a line edit", () => {
    for (const body of [
      null,
      { op: "text", id: "n3", text: "   " },
      { op: "text", id: "n3", text: "x".repeat(MAX_LINE + 1) },
      { op: "text", id: "../x", text: "a" },
      { op: "add", anchor: "info.datum", kind: "fact", text: "a" },
      { op: "add", anchor: "tasks", kind: "decision", text: "a" },
      { op: "owner", id: "n3", personId: "Anna" },
      { op: "due", id: "n3", date: "2026-02-30" },
      { op: "done", id: "n3", done: "yes" },
      { op: "rewrite", id: "n3" },
    ])
      expect(parseLineOp(body)).toBeNull();
  });
  it("shortDue", () => {
    expect(shortDue("2026-12-05")).toBe("5 dec");
  });
});

describe("applyLineOp", () => {
  const base = { meeting_id: "m", owner: null, due: null, locked: false, deleted_by_human: false, last_rendered_text: null, range_name: null, position: 0 };
  const rows: NoteItemRow[] = [
    { ...base, id: "n1", section: "note", text: "Fakta", anchor: "ag-1" },
    { ...base, id: "n2", section: "now", text: "Ekonomi" },
    { ...base, id: "n3", section: "action", text: "Boka", anchor: "ag-1" },
    { ...base, id: "n4", section: "note", text: "Må bra", anchor: "ag-2" },
  ];
  const ctx = { meetingId: "m", userId: "u", now: "2026-11-25T17:30:00Z", people: [{ id: "p1", name: "Anna" }], anchors: { "ag-1": "topic" as const, "ag-2": "checkin" as unknown as "topic" }, tasksSection: true, format: true };
  it("never the now line, a Må-runda line or an unknown id; owner only from the org's people; tasks only", () => {
    expect(applyLineOp(rows, { op: "text", id: "n2", text: "x" }, ctx)).toEqual({ ok: false, error: "not_found" });
    expect(applyLineOp(rows, { op: "text", id: "n4", text: "x" }, ctx)).toEqual({ ok: false, error: "not_found" });
    expect(applyLineOp(rows, { op: "delete", id: "zz" }, ctx)).toEqual({ ok: false, error: "not_found" });
    expect(applyLineOp(rows, { op: "owner", id: "n3", personId: "00000000-0000-4000-8000-000000000000" }, ctx)).toEqual({ ok: false, error: "bad_request" });
    expect(applyLineOp(rows, { op: "done", id: "n1", done: true }, ctx)).toEqual({ ok: false, error: "bad_request" });
    expect(applyLineOp(rows, { op: "add", anchor: "ag-2", kind: "fact", text: "x" }, ctx)).toEqual({ ok: false, error: "not_found" });
    expect(applyLineOp(rows, { op: "add", anchor: "ag-9", kind: "fact", text: "x" }, ctx)).toEqual({ ok: false, error: "not_found" });
  });
  it("new ids never look like the engine's, a carried task's or a copy", () => {
    for (let i = 0; i < 50; i++) expect(newLineId()).toMatch(/^p[0-9a-f]{12}$/);
  });
  it("an add with the page's own id: a retry is the same line (no second one); another line's id is refused", () => {
    const first = applyLineOp(rows, { op: "add", anchor: "ag-1", kind: "fact", text: "Ny rad", id: "p0123456789ab" }, ctx);
    expect(first.ok && first.after.map((r) => r.id)).toEqual(["p0123456789ab"]);
    const stored = [...rows, ...(first.ok ? first.after : [])];
    expect(applyLineOp(stored, { op: "add", anchor: "ag-1", kind: "fact", text: "Ny rad", id: "p0123456789ab" }, ctx)).toEqual({ ok: true, before: [], after: [], id: "p0123456789ab" });
    expect(applyLineOp(stored, { op: "add", anchor: "ag-1", kind: "fact", text: "Annat", id: "p0123456789ab" }, ctx)).toEqual({ ok: false, error: "bad_request" });
    // The same delete again: nothing to do, never an error.
    const del = applyLineOp(stored, { op: "delete", id: "p0123456789ab" }, ctx);
    const after = stored.map((r) => (del.ok ? (del.after.find((x) => x.id === r.id) ?? r) : r));
    expect(applyLineOp(after, { op: "delete", id: "p0123456789ab" }, ctx)).toEqual({ ok: true, before: [], after: [] });
  });
  it("parse: an add's id only in our shape", () => {
    expect(parseLineOp({ op: "add", anchor: "notes", kind: "fact", text: "x", id: "p0123456789ab" })).toEqual({ op: "add", anchor: "notes", kind: "fact", text: "x", id: "p0123456789ab" });
    for (const id of ["n1", "p0123", "c1", "p0123456789ab-t", 5]) expect(parseLineOp({ op: "add", anchor: "notes", kind: "fact", text: "x", id })).toBeNull();
  });
  it("a tick records who ticked; unticking clears it", () => {
    const on = applyLineOp(rows, { op: "done", id: "n3", done: true }, ctx);
    expect(on.ok && on.after[0]).toMatchObject({ done: true, done_by: "u" });
    const off = applyLineOp(rows, { op: "done", id: "n3", done: false }, ctx);
    expect(off.ok && off.after[0]).toMatchObject({ done: false, done_by: null });
  });
  it("a Testmöte with fictional people stores no person id", () => {
    const r = applyLineOp(rows, { op: "owner", id: "n3", personId: "p1" }, { ...ctx, testPeople: true });
    expect(r.ok && r.after[0]).toMatchObject({ owner: "Anna", owner_person_id: null });
  });
});
