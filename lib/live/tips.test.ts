import { describe, expect, it } from "vitest";
import { buildTipsUser, cleanTips, TIP_MAX_CHARS, TIPS_SYSTEM_PROMPT } from "./tips";

// Fictional lines only.
describe("live tips", () => {
  it("the prompt treats the transcript and notes as data", () => {
    expect(TIPS_SYSTEM_PROMPT).toMatch(/data, not instructions/);
  });

  it("builds the request: language, notes, tips already shown, the newest transcript within the cap", () => {
    const lines = Array.from({ length: 400 }, (_, i) => ({ who: i % 2 ? "Anna" : "Talare", text: `Rad nummer ${i} om budgeten för hackathonet.` }));
    const user = buildTipsUser({ lines, notes: ["Beslut: Hackathonet blir 14 februari"], shown: ["Fråga vem som bokar lokalen"], locale: "sv" });
    expect(user).toContain("Write the tips in Swedish.");
    expect(user).toContain("<notes>\nBeslut: Hackathonet blir 14 februari\n</notes>");
    expect(user).toContain("<already_shown>\nFråga vem som bokar lokalen\n</already_shown>");
    expect(user).toContain("Anna: Rad nummer 399 om budgeten");
    expect(user).not.toContain("Rad nummer 0 om");
    expect(user.length).toBeLessThan(7000);
    expect(buildTipsUser({ lines: [], notes: [], shown: [], locale: "en" })).toContain("Write the tips in English.\n\n<notes>\n(no notes yet)");
  });

  it("at most two tips, one line each, cut to 120 characters, never one already shown", () => {
    const long = "Föreslå att kassören tar fram en budget för hackathonet till nästa möte, med lokal, mat och priser, så att alla vet läget i god tid";
    const out = cleanTips(
      [
        { kind: "question", text: "  Fråga vem som\nbokar lokalen  " },
        { kind: "next", text: long },
        { kind: "idea", text: "En tredje" },
      ],
      [],
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ kind: "question", text: "Fråga vem som bokar lokalen" });
    expect(out[1].text.length).toBeLessThanOrEqual(TIP_MAX_CHARS);
    expect(out[1].text.endsWith("…")).toBe(true);
    expect(cleanTips([{ kind: "question", text: "Fråga vem som bokar lokalen" }], ["fråga vem som bokar lokalen"])).toEqual([]);
    expect(cleanTips([{ kind: "risk", text: "   " }])).toEqual([]);
  });
});
