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
  const ctx = { meetingId: "m", userId: "u", now: "2026-11-25T17:30:00Z", people: [{ id: "p1", name: "Anna" }], anchors: { "ag-1": "topic" as const, "ag-2": "checkin" as const }, tasksSection: true, format: true };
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
  it("a Testmöte with fictional people stores no person id", () => {
    const r = applyLineOp(rows, { op: "owner", id: "n3", personId: "p1" }, { ...ctx, testPeople: true });
    expect(r.ok && r.after[0]).toMatchObject({ owner: "Anna", owner_person_id: null });
  });
});
