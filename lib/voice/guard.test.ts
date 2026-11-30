import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { chunkSeconds, identifyUsd, MAX_CHUNK_SECONDS, MIN_BILLED_SECONDS } = await import("./spend");
const { billedFromOutput } = await import("./jobs");
const { readLimited } = await import("./enrol");

// Röster's cost guard and enrolment limits (security review of #88). Pure; no paid calls.

describe("chunkSeconds: the browser's duration is only a claim", () => {
  it("is bounded by what the bytes can hold at 16 kbit/s and by 35 s", () => {
    // 30 s claimed, 90 KB: 90 000 × 8 / 16 000 = 45 s → the claim stands.
    expect(chunkSeconds(30_000, 90_000)).toBe(30);
    // A lying client claims 10 minutes for a 90 KB file: 35 s at most.
    expect(chunkSeconds(600_000, 90_000)).toBe(MAX_CHUNK_SECONDS);
    // Ten minutes claimed for 40 KB: what 40 KB can hold, 20 s.
    expect(chunkSeconds(600_000, 40_000)).toBe(20);
    // A huge file still never budgets more than 35 s.
    expect(chunkSeconds(600_000, 5_000_000)).toBe(MAX_CHUNK_SECONDS);
  });
  it("bills pyannote's 20 s minimum", () => {
    expect(chunkSeconds(3000, 90_000)).toBe(MIN_BILLED_SECONDS);
    expect(chunkSeconds(Number.NaN, 0)).toBe(MIN_BILLED_SECONDS);
    expect(identifyUsd(5, 0.16)).toBeCloseTo((20 / 3600) * 0.16, 10);
    expect(identifyUsd(30, 0.16)).toBeCloseTo((30 / 3600) * 0.16, 10);
  });
});

describe("billedFromOutput", () => {
  it("takes pyannote's own seconds when the output has them, else null", () => {
    expect(billedFromOutput({ billing: { seconds: 29.2 } })).toBe(30);
    expect(billedFromOutput({ duration: 31 })).toBe(31);
    expect(billedFromOutput({ identification: [] })).toBeNull();
    expect(billedFromOutput({ duration: -1 })).toBeNull();
    expect(billedFromOutput(null)).toBeNull();
  });
});

describe("readLimited: the enrolment body is cut off while streaming", () => {
  const stream = (chunks: number[], pulled: { n: number }) =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        const next = chunks.shift();
        if (next === undefined) return c.close();
        pulled.n++;
        c.enqueue(new Uint8Array(next));
      },
    });
  it("returns the bytes up to the limit", async () => {
    const pulled = { n: 0 };
    expect((await readLimited(stream([400, 400], pulled), 1000))?.byteLength).toBe(800);
  });
  it("stops reading past the limit and never pulls the rest", async () => {
    const pulled = { n: 0 };
    expect(await readLimited(stream([600, 600, 600, 600, 600], pulled), 1000)).toBeNull();
    expect(pulled.n).toBeLessThanOrEqual(3);
  });
  it("an empty body is empty", async () => {
    expect((await readLimited(null, 10))?.byteLength).toBe(0);
  });
});
