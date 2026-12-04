import { describe, expect, it } from "vitest";
import { applyOps } from "@/lib/notes/engine";
import { repeats } from "@/lib/notes/duplicates";
import type { NotesItem, NotesOp } from "@/lib/notes/schema";

// Fictional lines only.
describe("repeats: a note that mostly repeats another line", () => {
  it("a note restating a task or decision repeats it, also across inflections (å/ä/ö)", () => {
    expect(repeats("Affischen i fönstret uppdateras", "Uppdatera affischen i verkstadsfönstret med de nya tiderna")).toBe(false);
    expect(repeats("Affischen uppdateras med nya tider", "Uppdatera affischen med de nya tiderna")).toBe(true);
    expect(repeats("Öppet hus söndag 15 mars", "Öppet hus söndag 15 mars kl. 10–16")).toBe(true);
    expect(repeats("Ropes and quickdraws ordered by Friday", "Order the ropes and quickdraws by Friday")).toBe(true);
  });

  it("a different figure is new information, never a repeat", () => {
    expect(repeats("Hyran 4 000 kr i månaden", "Hyran 4 500 kr i månaden")).toBe(false);
    expect(repeats("Budget 12 500 kr", "Budget upp till 12 500 kr för rep")).toBe(true);
  });

  it("a same-topic note with its own substance is kept; a one-word note is never judged", () => {
    expect(repeats("Hyresvärden svarar 12 mars; bokningen väntar på det", "Boka lokalen när hyresvärden svarat")).toBe(false);
    expect(repeats("Lokalen", "Lokalen bokas")).toBe(false);
  });
});

const base: NotesItem[] = [
  { id: "n1", section: "action", text: "Uppdatera affischen med de nya tiderna", owner: "Omar Nilsson" },
  { id: "n2", section: "decision", text: "Öppet hus söndag 15 mars kl. 10–16" },
  { id: "n3", section: "now", text: "Sponsorer och mejl till företagen" },
];
const add = (id: string, text: string): NotesOp => ({ op: "add", item: { id, section: "note", text } });

describe("applyOps: duplicate notes", () => {
  it("live: a note repeating a task is ignored quietly (not dropped), others are added", () => {
    const r = applyOps(base, [add("m1", "Affischen uppdateras med nya tider"), add("m2", "Hyresvärden svarar 12 mars")], { nextId: "n4" });
    expect(r.items.map((i) => i.text)).toContain("Hyresvärden svarar 12 mars");
    expect(r.items.some((i) => i.text === "Affischen uppdateras med nya tider")).toBe(false);
    expect(r.dropped).toBe(0);
    expect(r.ignored).toBe(1);
  });

  it("live: a note matching only the now line is kept (the now line moves on)", () => {
    const r = applyOps(base, [add("m1", "Sponsorer: mejl till företagen")], { nextId: "n4" });
    expect(r.items.some((i) => i.section === "note")).toBe(true);
  });

  it("final pass (v1): an older note repeating a decision or the now line is removed with a remove op", () => {
    const items = [...base, { id: "n4", section: "note" as const, text: "Öppet hus blir söndag 15 mars" }, { id: "n5", section: "note" as const, text: "Mejl till sponsorföretagen" }, { id: "n6", section: "note" as const, text: "Hyresvärden svarar 12 mars" }];
    const r = applyOps(items, [], { final: true, nextId: "n7" });
    expect(r.ops).toEqual([{ op: "remove", id: "n4" }, { op: "remove", id: "n5" }]);
    expect(r.items.map((i) => i.id)).toEqual(["n1", "n2", "n3", "n6"]);
  });

  it("final pass (topics): the now line is not in the Doc, so a note matching it stays", () => {
    const items = [...base, { id: "n5", section: "note" as const, text: "Mejl till sponsorföretagen", anchor: "ag-1" }];
    const r = applyOps(items, [], { final: true, nextId: "n6", topics: [{ key: "ag-1", label: "Sponsorer" }] });
    expect(r.items.some((i) => i.id === "n5")).toBe(true);
  });

  it("final pass: a decision added in the same batch removes a fresh note's add, no remove op", () => {
    const ops: NotesOp[] = [add("m1", "Medlemsavgiften 300 kr nästa år"), { op: "add", item: { id: "m2", section: "decision", text: "Medlemsavgiften blir 300 kr nästa år" } }];
    const r = applyOps(base, ops, { final: true, nextId: "n4" });
    expect(r.ops).toHaveLength(1);
    expect(r.ops[0]).toMatchObject({ op: "add", item: { section: "decision" } });
    expect(r.ignored).toBe(1);
  });
});
