import { describe, expect, it } from "vitest";
import { voiceLevel } from "./align";
import { barShift, bestTurn, capLines, cutLine, linesForChunk, MATCH_MARGIN, matchCosineFor, MAX_LINE_MS, MAX_LINES_PER_CHUNK, MAX_SCORED_MS_PER_CHUNK, OVER_HUMAN_MARGIN } from "./pick";
import { VOICE_OVER_HUMAN } from "./precedence";
import { MATCH_COSINE, normalize, SUGGEST_COSINE } from "./score";

const T0 = Date.parse("2026-12-07T09:00:00.000Z");
const seg = (i: number, atMs: number, ms: number, wall = true) => ({
  el_session_id: "s",
  segment_index: i,
  run_index: 0,
  start_ms: 1000 + atMs,
  end_ms: 1000 + atMs + ms,
  wall_start_at: wall ? new Date(T0 + atMs).toISOString() : null,
});

describe("linesForChunk", () => {
  it("takes lines with a browser time that start in the chunk and last 1.5 s", () => {
    const lines = linesForChunk(T0, 30_000, [seg(0, 0, 2000), seg(1, 5000, 1400), seg(2, 10_000, 3000, false), seg(3, 29_000, 4000), seg(4, 30_000, 4000), seg(5, -500, 3000)]);
    expect(lines.map((l) => l.key)).toEqual(["s:0:0", "s:3:0"]);
    expect(lines[1]).toEqual({ key: "s:3:0", startMs: T0 + 29_000, endMs: T0 + 33_000 });
  });
  it("skips a line longer than ten minutes (not a transcript line), never fails the chunk", () => {
    expect(linesForChunk(T0, 30_000, [seg(0, 0, 11 * 60_000), seg(1, 1000, 2000)]).map((l) => l.key)).toEqual(["s:1:0"]);
  });
});

describe("capLines: a crafted chunk can't ask for unbounded work", () => {
  const l = (i: number, ms: number) => ({ key: `k${i}`, startMs: T0 + i * 10, endMs: T0 + i * 10 + ms });
  it("at most MAX_LINES_PER_CHUNK lines and MAX_SCORED_MS_PER_CHUNK of audio, in time order", () => {
    expect(capLines(Array.from({ length: 500 }, (_, i) => l(i, 2000)))).toHaveLength(MAX_LINES_PER_CHUNK);
    const long = capLines(Array.from({ length: 500 }, (_, i) => l(i, 60_000)));
    expect(long.length * MAX_LINE_MS).toBeLessThanOrEqual(MAX_SCORED_MS_PER_CHUNK);
    expect(long[0].key).toBe("k0");
    expect(capLines([l(0, 2000), l(1, 3000)])).toHaveLength(2);
  });
});

describe("cutLine", () => {
  const ramp = (n: number, base: number) => Float32Array.from({ length: n }, (_, i) => base + i / 1e6);
  it("cuts by time, and a line past its chunk takes the rest from the next", () => {
    const a = { startMs: T0, pcm: ramp(30 * 16_000, 0) };
    const b = { startMs: T0 + 30_000, pcm: ramp(30 * 16_000, 1) };
    const x = cutLine([b, a], { startMs: T0 + 29_000, endMs: T0 + 31_000 })!;
    expect(x).toHaveLength(32_000);
    expect(x[0]).toBeCloseTo(a.pcm[29 * 16_000]);
    expect(x[16_000]).toBeCloseTo(b.pcm[0]);
  });
  it("keeps the middle of a long line", () => {
    const a = { startMs: T0, pcm: ramp(60 * 16_000, 0) };
    const x = cutLine([a], { startMs: T0, endMs: T0 + 40_000 })!;
    expect(x).toHaveLength((MAX_LINE_MS / 1000) * 16_000);
    expect(x[0]).toBeCloseTo(a.pcm[10 * 16_000]);
  });
  it("a line running past the last chunk keeps only its real audio, never silence", () => {
    const a = { startMs: T0, pcm: ramp(30 * 16_000, 0.5) };
    const x = cutLine([a], { startMs: T0 + 27_000, endMs: T0 + 33_000 })!;
    expect(x).toHaveLength(3 * 16_000);
    expect(Math.min(...x.subarray(0, 1000))).toBeGreaterThan(0.4);
    expect(x[x.length - 1]).toBeCloseTo(a.pcm[a.pcm.length - 1]);
  });
  it("null when the audio is missing (a pause, a chunk not saved)", () => {
    expect(cutLine([{ startMs: T0, pcm: ramp(16_000, 0) }], { startMs: T0 + 500, endMs: T0 + 3000 })).toBeNull();
    expect(cutLine([], { startMs: T0, endMs: T0 + 3000 })).toBeNull();
  });
});

describe("bestTurn", () => {
  // Unit vectors at a chosen cosine to e0.
  const dim = 192;
  const e0 = normalize(Float32Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : 0)));
  const at = (cos: number, axis: number) => Float32Array.from({ length: dim }, (_, i) => (i === 0 ? cos : i === axis ? Math.sqrt(1 - cos * cos) : 0));
  const line = { startMs: T0, endMs: T0 + 3000 };

  it("names the closest voice over the match bar, spanning the line", () => {
    const t = bestTurn(line, e0, [
      { userId: "b", print: at(0.4, 2) },
      { userId: "a", print: at(MATCH_COSINE + 0.05, 1) },
    ])!;
    expect(t).toMatchObject({ userId: "a", startMs: line.startMs, endMs: line.endMs });
    expect(voiceLevel(t.confidence)).toBe("match");
  });
  it("between the bars: a suggestion; below: nothing; nobody enrolled: nothing", () => {
    expect(voiceLevel(bestTurn(line, e0, [{ userId: "a", print: at(SUGGEST_COSINE + 0.02, 1) }])!.confidence)).toBe("suggest");
    expect(bestTurn(line, e0, [{ userId: "a", print: at(SUGGEST_COSINE - 0.01, 1) }])).toBeNull();
    expect(bestTurn(line, e0, [])).toBeNull();
  });

  it("carries the line's key, so the voice belongs to that line only", () => {
    expect(bestTurn({ ...line, key: "s:1:0" }, e0, [{ userId: "a", print: at(0.8, 1) }])).toMatchObject({ lineKey: "s:1:0" });
  });

  it("two voices close together: at most a suggestion, whatever the cosine", () => {
    const t = bestTurn(line, e0, [
      { userId: "a", print: at(0.9, 1) },
      { userId: "b", print: at(0.9 - MATCH_MARGIN / 2, 2) },
    ])!;
    expect(t.userId).toBe("a");
    expect(voiceLevel(t.confidence)).toBe("suggest");
  });

  it("overrules a person's naming (VOICE_OVER_HUMAN) only with a clear lead", () => {
    const close = bestTurn(line, e0, [
      { userId: "a", print: at(0.95, 1) },
      { userId: "b", print: at(0.95 - (MATCH_MARGIN + OVER_HUMAN_MARGIN) / 2, 2) },
    ])!;
    expect(voiceLevel(close.confidence)).toBe("match");
    expect(close.confidence).toBeLessThan(VOICE_OVER_HUMAN);
    const clear = bestTurn(line, e0, [
      { userId: "a", print: at(0.95, 1) },
      { userId: "b", print: at(0.2, 2) },
    ])!;
    expect(clear.confidence).toBeGreaterThanOrEqual(VOICE_OVER_HUMAN);
    // Alone (nobody to lead), a sure voice still may.
    expect(bestTurn(line, e0, [{ userId: "a", print: at(0.95, 1) }])!.confidence).toBeGreaterThanOrEqual(VOICE_OVER_HUMAN);
  });

  it("the bar rises with the number of enrolled voices", () => {
    expect(barShift(1)).toBe(0);
    expect(barShift(4)).toBe(0);
    expect(matchCosineFor(16)).toBeCloseTo(MATCH_COSINE + 0.04);
    expect(matchCosineFor(50)).toBeGreaterThan(0.51);
    // Just over the measured bar: a match among four voices, only a suggestion among fifty.
    const others = (n: number) => Array.from({ length: n - 1 }, (_, i) => ({ userId: `o${i}`, print: at(0.1, 3 + i) }));
    const cand = { userId: "a", print: at(MATCH_COSINE + 0.02, 1) };
    expect(voiceLevel(bestTurn(line, e0, [cand, ...others(4)])!.confidence)).toBe("match");
    expect(voiceLevel(bestTurn(line, e0, [cand, ...others(50)])!.confidence)).toBe("suggest");
  });
});
