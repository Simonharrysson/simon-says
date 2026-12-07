import { describe, expect, it } from "vitest";
import { dominantVoice, lineTime, selfTestOutcome, shownConfidence, voiceLevel, voicesForLines, type LineTime } from "./align";
import { pickName } from "./precedence";

// Fictional ids and times only.
const SIMON = "11111111-1111-4111-8111-111111111111";
const ANNA = "22222222-2222-4222-8222-222222222222";
const T0 = Date.parse("2026-11-30T10:00:00.000Z");

describe("voiceLevel (thresholds)", () => {
  it("70 and up names the line, 50–69 is a suggestion, below is nothing", () => {
    expect(voiceLevel(100)).toBe("match");
    expect(voiceLevel(70)).toBe("match");
    expect(voiceLevel(69.9)).toBe("suggest");
    expect(voiceLevel(50)).toBe("suggest");
    expect(voiceLevel(49)).toBeNull();
    expect(voiceLevel(Number.NaN)).toBeNull();
  });
});

describe("lineTime", () => {
  it("uses the browser's wall time when the line has it, else meeting start + start_ms", () => {
    expect(lineTime({ start_ms: 3000, end_ms: 5000, wall_start_at: "2026-11-30T10:00:10.000Z" }, T0)).toEqual({
      startMs: T0 + 10_000,
      endMs: T0 + 12_000,
    });
    expect(lineTime({ start_ms: 3000, end_ms: 5000, wall_start_at: null }, T0)).toEqual({ startMs: T0 + 3000, endMs: T0 + 5000 });
  });
});

describe("voicesForLines", () => {
  it("needs half of the line covered; a zero-length line needs a turn around it", () => {
    const turns = [{ userId: SIMON, startMs: T0, endMs: T0 + 1000, confidence: 80 }];
    const v = voicesForLines(
      [
        { key: "half", startMs: T0 + 500, endMs: T0 + 1500 },
        { key: "less", startMs: T0 + 600, endMs: T0 + 1500 },
        { key: "point", startMs: T0 + 200, endMs: T0 + 200 },
      ],
      turns,
    );
    expect(v.get("half")?.userId).toBe(SIMON);
    expect(v.has("less")).toBe(false);
    expect(v.get("point")?.level).toBe("match");
  });

  it("a suggestion stays a suggestion", () => {
    const v = voicesForLines([{ key: "x", startMs: T0, endMs: T0 + 1000 }], [{ userId: ANNA, startMs: T0, endMs: T0 + 1000, confidence: 55 }]);
    expect(v.get("x")?.level).toBe("suggest");
  });
});

describe("dominantVoice (one name for a label)", () => {
  const lv = (userId: string, lineMs: number, level: "match" | "suggest" = "match") => ({ userId, lineMs, level, confidence: level === "match" ? 85 : 60, overlapMs: lineMs });
  it("names a label that is mostly one voice", () => {
    expect(dominantVoice([lv(SIMON, 8000), lv(SIMON, 4000), lv(ANNA, 2000)])).toEqual({ userId: SIMON, level: "match", confidence: 85 });
  });
  it("leaves a label two people share (labels drift) unnamed", () => {
    expect(dominantVoice([lv(SIMON, 5000), lv(ANNA, 5000)])).toBeNull();
  });
  it("needs a little talk first", () => {
    expect(dominantVoice([lv(SIMON, 1500)])).toBeNull();
  });
});

describe("pickName (precedence)", () => {
  const voice = { name: "Simon", personId: "p-simon", level: "match" as const };
  const suggestion = { ...voice, level: "suggest" as const };
  it("a human's naming beats a voice", () => {
    expect(pickName({ name: "Anna", namedBy: "human" }, voice)).toMatchObject({ name: "Anna", source: "human" });
    // Rows from before 0081 have no named_by: they count as human.
    expect(pickName({ name: "Anna", namedBy: null }, voice)).toMatchObject({ name: "Anna", source: "human" });
  });
  it("a voice beats the name round", () => {
    expect(pickName({ name: "Anna", namedBy: "round" }, voice)).toMatchObject({ name: "Simon", source: "voice", needsConfirm: false });
  });
  it("a voice beats a guess waiting for Stämmer, whoever wrote it", () => {
    expect(pickName({ name: "Anna", namedBy: null, needsConfirm: true }, voice)).toMatchObject({ name: "Simon", source: "voice" });
  });
  it("Inte samma person (split): no voice names the label again, match or suggestion", () => {
    expect(pickName({ name: null, split: true }, voice)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: null, split: true }, suggestion)).toMatchObject({ name: null, source: "label" });
    // A person naming it afterwards is what counts.
    expect(pickName({ name: "Anna", namedBy: "human", split: false }, voice)).toMatchObject({ name: "Anna", source: "human" });
  });
  it("the name round beats the label; a suggestion only fills a gap, as a question", () => {
    expect(pickName({ name: "Anna", namedBy: "round" }, suggestion)).toMatchObject({ name: "Anna", source: "round" });
    expect(pickName({ name: null }, suggestion)).toMatchObject({ name: "Simon", source: "suggest", needsConfirm: true });
    expect(pickName({ name: null }, null)).toMatchObject({ name: null, source: "label" });
  });
});

describe("Testa: selfTestOutcome", () => {
  it("the meeting bars", () => {
    expect(selfTestOutcome(70)).toBe("match");
    expect(selfTestOutcome(69)).toBe("near");
    expect(selfTestOutcome(50)).toBe("near");
    expect(selfTestOutcome(49)).toBe("miss");
  });

  it("shows the score only in steps of 10, never across a band's bar", () => {
    expect(shownConfidence(92)).toBe(90);
    expect(shownConfidence(100)).toBe(100);
    expect(shownConfidence(70)).toBe(70);
    expect(shownConfidence(69)).toBe(60);
    expect(shownConfidence(50)).toBe(50);
    expect(shownConfidence(49)).toBe(40);
    expect(shownConfidence(3)).toBe(0);
  });
});

describe("voicesForLines: a line's own voice (0106)", () => {
  const T = Date.parse("2026-12-07T09:00:00.000Z");
  it("a turn scored on a line belongs to that line only, never to a neighbour it overlaps", () => {
    const lines = [
      { key: "s:0:0", startMs: T, endMs: T + 4000 },
      // Overlaps the first line almost entirely (ElevenLabs runs can overlap): no voice of its own.
      { key: "s:1:0", startMs: T + 500, endMs: T + 3500 },
    ];
    const v = voicesForLines(lines, [{ userId: "anna", startMs: T, endMs: T + 4000, confidence: 90, lineKey: "s:0:0" }]);
    expect(v.get("s:0:0")).toMatchObject({ userId: "anna", level: "match" });
    expect(v.has("s:1:0")).toBe(false);
  });
  it("an older turn without a line key is still read by time", () => {
    const v = voicesForLines([{ key: "s:0:0", startMs: T, endMs: T + 4000 }], [{ userId: "bo", startMs: T, endMs: T + 4000, confidence: 75 }]);
    expect(v.get("s:0:0")).toMatchObject({ userId: "bo", level: "match" });
  });
});
