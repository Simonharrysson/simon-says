import { describe, expect, it } from "vitest";
import { selfTestOutcome, voiceLevel } from "./align";
import { cosine, cosineToPercent, decodeVoiceprint, encodeVoiceprint, FLOOR_COSINE, MATCH_COSINE, meanEmbedding, selfTestVerdict, speechSeconds, SUGGEST_COSINE, TOP_COSINE, windows } from "./score";

describe("cosineToPercent: the one map from the model's cosine to the app's 0–100", () => {
  it("puts the bars exactly where the measured thresholds are", () => {
    expect(cosineToPercent(MATCH_COSINE)).toBe(70);
    expect(cosineToPercent(SUGGEST_COSINE)).toBe(50);
    expect(voiceLevel(cosineToPercent(MATCH_COSINE))).toBe("match");
    expect(voiceLevel(cosineToPercent(MATCH_COSINE - 0.001))).toBe("suggest");
    expect(voiceLevel(cosineToPercent(SUGGEST_COSINE))).toBe("suggest");
    expect(voiceLevel(cosineToPercent(SUGGEST_COSINE - 0.001))).toBeNull();
  });
  it("is monotone, 0 at the floor, 100 at the top, and safe on nonsense", () => {
    let prev = -1;
    for (let c = -1; c <= 1; c += 0.005) {
      const p = cosineToPercent(c);
      expect(p).toBeGreaterThanOrEqual(prev);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(100);
      prev = p;
    }
    expect(cosineToPercent(FLOOR_COSINE)).toBe(0);
    expect(cosineToPercent(TOP_COSINE)).toBe(100);
    expect(cosineToPercent(Number.NaN)).toBe(0);
  });
  it("a shown 70 % is never below the match bar (rounded down)", () => {
    for (let c = 0.3; c < 0.6; c += 0.0007) if (cosineToPercent(c) >= 70) expect(c).toBeGreaterThanOrEqual(MATCH_COSINE);
  });
});

describe("voiceprints", () => {
  it("round-trip as text; anything else (an old pyannote voiceprint) is not one", () => {
    const v = meanEmbedding([Float32Array.from({ length: 192 }, (_, i) => Math.sin(i))]);
    const back = decodeVoiceprint(encodeVoiceprint(v))!;
    expect(cosine(v, back)).toBeCloseTo(1, 6);
    expect(decodeVoiceprint("AAAA")).toBeNull();
    expect(decodeVoiceprint("x".repeat(2000))).toBeNull();
  });
  it("a mean of windows: 4 s every 2 s, the end covered", () => {
    expect(windows(3 * 16_000)).toEqual([[0, 48_000]]);
    const w = windows(10.5 * 16_000);
    expect(w[0]).toEqual([0, 64_000]);
    expect(w.at(-1)![1]).toBe(10.5 * 16_000);
    expect(windows(0)).toEqual([]);
  });
});

describe("speechSeconds", () => {
  it("counts loud frames, not silence or a faint noise floor", () => {
    const pcm = new Float32Array(10 * 16_000);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (Math.random() - 0.5) * 0.002; // floor
    for (let i = 2 * 16_000; i < 6 * 16_000; i++) pcm[i] = 0.3 * Math.sin(i / 7); // 4 s of "voice"
    expect(speechSeconds(pcm)).toBeGreaterThan(3.8);
    expect(speechSeconds(pcm)).toBeLessThan(4.2);
    expect(speechSeconds(new Float32Array(16_000))).toBe(0);
  });
});

describe("Testa's verdict", () => {
  it("too little speech is short, never a score", () => expect(selfTestVerdict(0.9, 3)).toEqual({ outcome: "short" }));
  it("on the meeting bars, shown in steps of 10", () => {
    expect(selfTestVerdict(MATCH_COSINE, 8)).toEqual({ outcome: "match", confidence: 70 });
    expect(selfTestVerdict(0.4, 8)).toMatchObject({ outcome: "near" });
    expect(selfTestVerdict(0.1, 8)).toEqual({ outcome: "miss", confidence: 0 });
    expect(selfTestOutcome(69)).toBe("near");
  });
});
