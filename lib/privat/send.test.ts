import { describe, expect, it } from "vitest";
import { privatTaskRows, taskTextWithDue } from "./send";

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
