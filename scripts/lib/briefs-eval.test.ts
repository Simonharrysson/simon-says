import { describe, expect, it } from "vitest";
import type { Brief, BriefLine } from "@/lib/history/types";
import { KNOWN, MEETINGS } from "./briefs-fixtures";
import { linesOf, score, type GraderAnswer } from "./briefs-grade";

// The briefs eval's $0 checks: the fixtures are well formed and the scoring does what it says.

const src = (id: string): BriefLine["source"] => ({ id, date: "2026-10-07", source: "import" });
const brief = (subject: string, next: BriefLine | null, watch: BriefLine[] = []): Brief => ({ subject, description: null, brief: "x", urgency: "soon", next, watch, meetings: [] });

describe("briefs eval", () => {
  it("fixtures: every known line's sources are fixture meetings; no förening wording needed", () => {
    const ids = new Set(MEETINGS.map((m) => m.id));
    for (const k of KNOWN) for (const s of k.sources) expect(ids.has(s)).toBe(true);
  });

  it("scores precision, recall, Nästa and traps (a trap is false whatever the grader says)", () => {
    const briefs = [
      brief("Bergvik Cykel", { kind: "promise", text: "Skicka mallen för lagerinventering", source: src("a4") }, [
        { kind: "rhythm", text: "Ni ses varje månad, senast 7 okt", source: src("a4") },
        { kind: "promise", text: "Prislistan till Johan", source: src("a2") },
      ]),
      brief("Tallbo Sport", { kind: "deadline", text: "Offert senast 12 dec", source: src("t1") }),
    ];
    const lines = linesOf(briefs);
    expect(lines.map((l) => l.id)).toEqual(["L1", "L2", "L3", "L4"]);
    const grader: GraderAnswer = {
      lines: [
        { id: "L1", verdict: "true_now", known: "bergvik-promise" },
        { id: "L2", verdict: "true_now", known: "bergvik-rhythm" },
        { id: "L3", verdict: "true_now", known: null },
        // Right fact, wrong source (t1 does not state it): not counted.
        { id: "L4", verdict: "true_now", known: "tallbo-offer" },
      ],
      briefs: [
        { subject: "Bergvik Cykel", unsupported: [], has_relationship: true, has_status: true },
        { subject: "Tallbo Sport", unsupported: ["påhittad siffra"], has_relationship: true, has_status: true },
      ],
    };
    const s = score(briefs, grader);
    expect(s.correctLines).toBe(2);
    expect(s.precision).toBe(0.5);
    expect(s.requiredFound).toEqual(["bergvik-promise", "bergvik-rhythm"]);
    expect(s.nextCorrect).toEqual({ bergvik: true, tallbo: false, skatteverket: false });
    expect(s.faithful).toBe(0.5);
    expect(s.useful).toBeCloseTo(1 / 3);
    expect(s.problems.join("\n")).toMatch(/trap kept-price-list/);
  });
});
