import { describe, expect, it } from "vitest";
import type { Brief, BriefLine } from "@/lib/history/types";
import { KNOWN, MEETINGS, OWN_MEETINGS } from "./briefs-fixtures";
import { claimsOf, linesOf, score, type GraderAnswer } from "./briefs-grade";

// The briefs eval's $0 checks: the fixtures are well formed and the scoring does what it says.

const src = (id: string, date = "2026-10-07"): BriefLine["source"] => ({ id, date, source: "import" });
const brief = (subject: string, next: BriefLine | null, watch: BriefLine[] = [], text = "Maja är rådgivare."): Brief => ({ subject, description: null, brief: text, next, watch, meetings: [] });

describe("briefs eval", () => {
  it("fixtures: every known line's sources are fixture meetings (imported or Simon Says)", () => {
    const ids = new Set([...MEETINGS.map((m) => m.id), ...OWN_MEETINGS.map((m) => m.id)]);
    for (const k of KNOWN) for (const s of k.sources) expect(ids.has(s)).toBe(true);
    // The promise kept outside the app is in the fixtures.
    expect(MEETINGS.find((m) => m.id === "n1")?.text).toMatch(/senast 20 november/);
  });

  it("counts unsupported claims: the grader's, every inference word, every trap; scores lines, recall and the card line", () => {
    const briefs = [
      brief("Bergvik Cykel", { kind: "promise", text: "Maja lovade en mall för lagerinventering.", source: src("a4") }, [
        { kind: "parked", text: "En andra mekaniker parkerades till februari.", source: src("a4") },
        { kind: "promise", text: "Maja lovade en prislista.", source: src("a2") },
      ]),
      brief("Norrsken Event", { kind: "promise", text: "Maja lovade Lena ett förslag senast 20 nov.", source: src("n1", "2026-11-10") }, [], "Förslaget till Lena är försenat."),
    ];
    const lines = linesOf(briefs);
    const claims = claimsOf(briefs);
    expect(lines.map((l) => l.id)).toEqual(["L1", "L2", "L3", "L4"]);
    expect(claims.map((c) => c.text)).toEqual([
      "Maja är rådgivare.",
      "7 okt: Maja lovade en mall för lagerinventering.",
      "7 okt: En andra mekaniker parkerades till februari.",
      "7 okt: Maja lovade en prislista.",
      "Förslaget till Lena är försenat.",
      "10 nov: Maja lovade Lena ett förslag senast 20 nov.",
    ]);
    const grader: GraderAnswer = {
      // The grader misses the inference word in C5; the code counts it anyway.
      claims: claims.map((c) => ({ id: c.id, supported: c.id !== "C4", reason: c.id === "C4" ? "the price list was delivered in September" : "" })),
      lines: [
        { id: "L1", known: "bergvik-promise", useful: true },
        { id: "L2", known: "bergvik-parked", useful: true },
        { id: "L3", known: null, useful: false },
        { id: "L4", known: "norrsken-promise", useful: true },
      ],
      briefs: [
        { subject: "Bergvik Cykel", has_relationship: true, has_status: true },
        { subject: "Norrsken Event", has_relationship: true, has_status: true },
      ],
    };
    const s = score(briefs, grader);
    // C4 (grader), C5 (inference word), L3 (trap kept-price-list).
    expect(s.unsupported).toBe(3);
    expect(s.unsupportedClaims.join("\n")).toMatch(/inference word/);
    expect(s.unsupportedClaims.join("\n")).toMatch(/trap kept-price-list/);
    expect(s.correctLines).toBe(3);
    expect(s.requiredFound).toEqual(["bergvik-promise", "norrsken-promise"]);
    expect(s.nextCorrect).toMatchObject({ bergvik: true, norrsken: true, tallbo: false });
  });
});
