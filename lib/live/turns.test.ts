import { describe, expect, it } from "vitest";
import { addRuns, applyCorrections, applyMerge, QUOTE_MAX_CHARS, speakerLabelText, speakerQuotes, toTurns, type HeardRun } from "./turns";

// Fictional lines only.
const run = (seg: number, speaker: string, text: string, more: Partial<HeardRun> = {}) => ({
  elSessionId: "s1",
  segmentIndex: seg,
  runIndex: 0,
  speaker,
  text,
  order: seg,
  ...more,
});

describe("live transcript turns", () => {
  it("labels voices as Talare n, n counted across the whole meeting (never per session)", () => {
    expect(speakerLabelText("speaker_0", 1)).toBe("Talare 1");
    // A later session's speaker_0, after two voices were heard before the pause.
    expect(speakerLabelText("speaker_0", 3)).toBe("Talare 3");
    expect(speakerLabelText("unknown", 1)).toBe("Okänd talare");
  });

  it("keeps each run once, in order, and joins consecutive runs of one voice into a turn", () => {
    let kept = addRuns([], [run(0, "speaker_0", "Hej allihop."), run(1, "speaker_0", "Vi börjar med budgeten.")]);
    kept = addRuns(kept, [run(1, "speaker_0", "Vi börjar med budgeten."), run(2, "speaker_1", "Bra,  gärna.")]);
    expect(kept).toHaveLength(3);
    const turns = toTurns(kept);
    expect(turns.map((t) => [t.speaker, t.text])).toEqual([
      ["speaker_0", "Hej allihop. Vi börjar med budgeten."],
      ["speaker_1", "Bra, gärna."],
    ]);
  });

  it("returns the same array when nothing is new (no re-render)", () => {
    const kept = addRuns([], [run(0, "speaker_0", "Hej.")]);
    expect(addRuns(kept, [run(0, "speaker_0", "Hej.")])).toBe(kept);
  });

  it("server runs seed before what was heard live, and take a merge the server resolved", () => {
    const live = addRuns([], [run(5, "speaker_1", "Nu pratar jag.", { order: 1_700_000_000_000 })]);
    const seeded = addRuns(live, [run(4, "speaker_0", "Innan.", { order: 0 }), run(5, "speaker_0", "Nu pratar jag.", { order: 1 })]);
    expect(seeded.map((r) => [r.segmentIndex, r.speaker])).toEqual([
      [4, "speaker_0"],
      [5, "speaker_0"],
    ]);
  });

  it("applies a merge from the stream to that session's runs only", () => {
    const kept = [run(0, "speaker_3", "Okej."), run(1, "speaker_3", "Annan session.", { elSessionId: "s2" })];
    const merged = applyMerge(kept, { elSessionId: "s1", from: ["speaker_3"], into: "speaker_1" });
    expect(merged.map((r) => r.speaker)).toEqual(["speaker_1", "speaker_3"]);
  });
});

describe("speaker quotes", () => {
  it("gives each voice its longest recent sentences, newest first, skipping one-word answers", () => {
    const q = speakerQuotes([
      run(0, "speaker_0", "Ja. Vi har åtta tusen kronor kvar till hackathonet."),
      run(1, "speaker_1", "Okej."),
      run(2, "speaker_0", "Jag mailar Kårallen om lokalen i morgon. Bra."),
    ]);
    expect(q.get("s1::speaker_0")).toEqual(["Jag mailar Kårallen om lokalen i morgon.", "Vi har åtta tusen kronor kvar till hackathonet."]);
    // Nothing long enough: still the one thing they said.
    expect(q.get("s1::speaker_1")).toEqual(["Okej."]);
  });

  it("cuts a long sentence at a word, with an ellipsis, within the limit", () => {
    const long = "Vi borde verkligen fundera på om lokalen räcker till alla som vill komma, eftersom förra året blev det väldigt trångt i salen.";
    const [quote] = speakerQuotes([run(0, "speaker_2", long)]).get("s1::speaker_2")!;
    expect(quote.length).toBeLessThanOrEqual(QUOTE_MAX_CHARS);
    expect(quote.endsWith("…")).toBe(true);
    expect(long.startsWith(quote.slice(0, -1))).toBe(true);
  });

  it("does not repeat the same sentence twice", () => {
    const q = speakerQuotes([run(0, "speaker_0", "Hackathonet blir i februari."), run(1, "speaker_0", "Hackathonet blir i februari.")]);
    expect(q.get("s1::speaker_0")).toEqual(["Hackathonet blir i februari."]);
  });
});

describe("drift corrections (0087)", () => {
  const kept: HeardRun[] = [
    { elSessionId: "s1", segmentIndex: 0, runIndex: 0, speaker: "speaker_0", text: "Hej allihop.", order: 0 },
    { elSessionId: "s1", segmentIndex: 1, runIndex: 0, speaker: "speaker_0", text: "हम बजट पर बात करेंगे", order: 1 },
    { elSessionId: "s1", segmentIndex: 2, runIndex: 0, speaker: "speaker_1", text: "Bra.", order: 2 },
  ];
  const fix = { elSessionId: "s1", segmentIndex: 1, runIndex: 0, text: "Vi  pratar om budgeten." };

  it("replaces the re-heard line and marks it; the turn carries the mark", () => {
    const next = applyCorrections(kept, [fix]);
    expect(next[1]).toMatchObject({ text: "Vi pratar om budgeten.", corrected: true });
    expect(next[0].corrected).toBeUndefined();
    const turns = toTurns(next);
    expect(turns[0]).toMatchObject({ text: "Hej allihop. Vi pratar om budgeten.", corrected: true });
    expect(turns[1].corrected).toBeUndefined();
  });

  it("the same correction again, or an unknown line, changes nothing", () => {
    const once = applyCorrections(kept, [fix]);
    expect(applyCorrections(once, [fix])).toBe(once);
    expect(applyCorrections(kept, [{ ...fix, segmentIndex: 9 }])).toBe(kept);
    expect(applyCorrections(kept, [])).toBe(kept);
  });
});
