import { describe, expect, it } from "vitest";
import { isEmptyNotes, liveNotes } from "./live-notes";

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
      { "ag-1": "checkin" },
    );
    expect(isEmptyNotes(n)).toBe(true);
  });
});
