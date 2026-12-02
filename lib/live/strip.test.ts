import { describe, expect, it } from "vitest";
import type { ShownTurn } from "@/components/live/LiveTranscript";
import { stripLines } from "./strip";

// Fictional lines only.
const turn = (n: number, who: string, text: string, named = true): ShownTurn => ({ key: `s1:${n}:0`, speakerKey: `s1::${n}`, who, named, nameable: true, text });
const turns = [turn(0, "Anna Berg", "Då går vi vidare."), turn(1, "Erik Lund", "Lokalen är bokad."), turn(2, "Talare 4", "Hur mycket kostar den?", false)];

describe("transcript strip lines", () => {
  it("the last two turns when nothing is half-heard", () => {
    expect(stripLines(turns, "").map((l) => [l.who, l.text])).toEqual([
      ["Erik Lund", "Lokalen är bokad."],
      ["Talare 4", "Hur mycket kostar den?"],
    ]);
  });

  it("the newest turn and the half-heard line under it, with one stable key", () => {
    const lines = stripLines(turns, "  och om vi tar femtio ");
    expect(lines.map((l) => l.key)).toEqual(["s1:2:0", "partial"]);
    expect(lines[1]).toMatchObject({ who: null, partial: true, text: "och om vi tar femtio" });
  });

  it("nothing heard yet: nothing; only a partial: just that", () => {
    expect(stripLines([], "")).toEqual([]);
    expect(stripLines([], "hej")).toEqual([{ key: "partial", who: null, named: false, text: "hej", partial: true }]);
  });

  it("one line only: the partial wins, never every turn", () => {
    expect(stripLines(turns, "hej", 1).map((l) => l.key)).toEqual(["partial"]);
    expect(stripLines(turns, "", 1).map((l) => l.key)).toEqual(["s1:2:0"]);
  });

  it("a long monologue keeps its newest words", () => {
    const long = "ord ".repeat(100).trim() + " slutet";
    const [l] = stripLines([turn(5, "Anna Berg", long)], "");
    expect(l.text.length).toBeLessThanOrEqual(141);
    expect(l.text.endsWith("slutet")).toBe(true);
  });
});
