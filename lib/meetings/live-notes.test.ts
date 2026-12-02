import { describe, expect, it } from "vitest";
import { earlierTopics, isEmptyNotes, liveNotes } from "./live-notes";

/** LEGACY: the role an old meeting with Må-runda hiding on stored; rows under it stay hidden (lib/meetings/legacy-checkin.ts). */
const LEGACY_CHECKIN = "checkin" as never;

const row = (id: string, section: "decision" | "action" | "now" | "attendees" | "note", text: string, more: Partial<{ deleted_by_human: boolean; anchor: string | null; position: number }> = {}) => ({
  id,
  section,
  text,
  deleted_by_human: false,
  anchor: null,
  position: Number(id.replace(/\D/g, "")) || 0,
  ...more,
});

describe("live notes of a meeting without a Doc (0074)", () => {
  it("groups the rows as the meeting page does, in order, with Swedish text intact", () => {
    const n = liveNotes([
      row("n3", "decision", "Vi köper nya flaggor till klubbhuset"),
      row("n1", "now", "Budget 2027"),
      row("n2", "note", "Åsa redovisade kassan: 12 400 kr"),
      row("n4", "action", "☐ Örjan beställer flaggor"),
      row("n5", "attendees", "Åsa Öberg, Örjan Ek"),
      row("n6", "now", "Övriga frågor"),
    ]);
    expect(n.now).toBe("Övriga frågor");
    expect(n.decisions).toEqual([{ id: "n3", text: "Vi köper nya flaggor till klubbhuset" }]);
    expect(n.points).toEqual([{ id: "n2", text: "Åsa redovisade kassan: 12 400 kr" }]);
    expect(n.attendees).toEqual(["Åsa Öberg, Örjan Ek"]);
    expect(isEmptyNotes(n)).toBe(false);
  });

  it("leaves out what a human deleted, empty lines, the Må-runda and server info rows", () => {
    const n = liveNotes(
      [
        row("n1", "decision", "Borttaget", { deleted_by_human: true }),
        row("n2", "decision", "   "),
        row("n3", "note", "Alla mår bra", { anchor: "ag-1" }),
        row("n4", "note", "Tid: 18.00", { anchor: "info.tid" }),
      ],
      { "ag-1": LEGACY_CHECKIN },
    );
    expect(isEmptyNotes(n)).toBe(true);
  });
});

describe("Hittills: the topics so far (the notes writes' earlier `now` lines)", () => {
  it("lists each earlier topic once, oldest first, never the current one", () => {
    expect(earlierTopics(["Budget", "Budget", "Lokal", null, "budget.", "Rekrytering", "Övriga frågor"], "Övriga frågor")).toEqual(["Lokal", "budget.", "Rekrytering"]);
  });

  it("keeps only the newest few", () => {
    expect(earlierTopics(["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8"], null, 3)).toEqual(["A6", "A7", "A8"]);
  });

  it("is part of the live notes, and a meeting with only a past topic is not empty", () => {
    const n = liveNotes([row("n1", "now", "Rekrytering")], null, ["Budget", "Rekrytering"]);
    expect(n.earlier).toEqual(["Budget"]);
    expect(isEmptyNotes({ now: null, earlier: ["Budget"], decisions: [], points: [], attendees: [] })).toBe(false);
  });

  it("never brings back a topic a person deleted from the notes", () => {
    const n = liveNotes(
      [row("n1", "now", "Budget", { deleted_by_human: true }), row("n2", "now", "Rekrytering")],
      null,
      ["Budget", "Lokal", "Rekrytering"],
    );
    expect(n.now).toBe("Rekrytering");
    expect(n.earlier).toEqual(["Lokal"]);
    // Same match as the trail: case, trailing punctuation and the 200-character cut.
    expect(earlierTopics(["Budget", "Lokal"], null, 6, ["budget."])).toEqual(["Lokal"]);
    expect(earlierTopics(["x".repeat(200), "Lokal"], null, 6, ["x".repeat(230)])).toEqual(["Lokal"]);
  });
});
