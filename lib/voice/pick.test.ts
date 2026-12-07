import { describe, expect, it } from "vitest";
import { voiceLevel } from "./align";
import { bestTurn, cutLine, linesForChunk, MAX_LINE_MS } from "./pick";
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
});
