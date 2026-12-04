import { describe, expect, it } from "vitest";
import { notesLines, privatTaskRows, taskTextWithDue } from "./send";

describe("a task's stored text", () => {
  it("keeps the due date, cutting the text first so both fit in 500", () => {
    expect(taskTextWithDue("Skriv inledningen", "torsdag")).toBe("Skriv inledningen (torsdag)");
    expect(taskTextWithDue("Skriv inledningen", null)).toBe("Skriv inledningen");
    const long = taskTextWithDue("x".repeat(600), "fredag");
    expect(long).toHaveLength(500);
    expect(long.endsWith(" (fredag)")).toBe(true);
    expect(taskTextWithDue("x".repeat(600), null)).toHaveLength(500);
  });
});

describe("privatTaskRows: what save_private_summary stores", () => {
  it("only the user's own tasks are mine; unowned and others' are not", () => {
    const rows = privatTaskRows(
      [
        { text: "Läsa kap 4", owner: "Kim Testsson", due: "fredag" },
        { text: "Skicka formuläret", owner: "Martin", due: null },
        { text: "Föreslå aktiviteter", owner: null, due: null },
        { text: "Boka rum", owner: "jag", due: null },
      ],
      "Kim Testsson",
    );
    expect(rows).toEqual([
      // The user's own: no owner text (their name would show after it in Sedan sist).
      { text: "Läsa kap 4 (fredag)", owner: null, mine: true },
      { text: "Skicka formuläret", owner: "Martin", mine: false },
      { text: "Föreslå aktiviteter", owner: null, mine: false },
      { text: "Boka rum", owner: null, mine: true },
    ]);
  });
});

describe("notesLines", () => {
  const row = (over: Record<string, unknown>) => ({ id: "n1", copy_of: null, section: "note" as const, text: "", owner: null, due: null, deleted_by_human: false, ...over });

  it("a topic-led recording's Att göra copies are not sent twice", () => {
    const lines = notesLines([
      row({ id: "n1", section: "note", text: "Kapitel 4 handlar om grafer." }),
      row({ id: "n2", section: "action", text: "Läsa kapitel 5", owner: "Alva", due: "fredag" }),
      row({ id: "n2-t", section: "action", text: "Läsa kapitel 5", owner: "Alva", due: "fredag" }),
      row({ id: "x9", copy_of: "n2", section: "action", text: "Läsa kapitel 5", owner: "Alva" }),
    ]);
    expect(lines).toEqual(["Note: Kapitel 4 handlar om grafer.", "Task (Alva): Läsa kapitel 5 (fredag)"]);
  });

  it("a flat recording's rows (no id or copy_of read) are kept", () => {
    expect(notesLines([{ section: "decision", text: "Vi tar tåget.", owner: null, due: null, deleted_by_human: false }])).toEqual(["Decision: Vi tar tåget."]);
  });
});
