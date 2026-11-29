import { describe, expect, it } from "vitest";
import { limiterCurve } from "./call-capture";
import { mixBlocks, softLimit } from "./call";
import { audioPath, checkChunkBody, END_GRACE_MS, MAX_CHUNK_BYTES, mayUpload, parseChunkHeaders } from "./upload";

const NOW = Date.UTC(2026, 10, 29, 18, 0, 0);
const headers = (over: Record<string, string | null> = {}) => {
  const base: Record<string, string> = {
    "content-type": "audio/webm",
    "x-audio-chunk-id": "0b9c4f1e-3a3b-4c3e-9a51-7f6d2e1c0a11",
    "x-audio-started-at": new Date(NOW - 30_000).toISOString(),
    "x-audio-duration-ms": "30000",
  };
  const h = new Headers();
  for (const [k, v] of Object.entries({ ...base, ...over })) if (v !== null) h.set(k, v);
  return h;
};

describe("audio upload checks", () => {
  it("builds the path itself: <org>/<meeting>/<seq>.webm", () => {
    expect(audioPath("o", "m", 7)).toBe("o/m/7.webm");
  });

  it("takes a well-formed chunk", () => {
    expect(parseChunkHeaders(headers(), NOW)).toEqual({ chunkId: "0b9c4f1e-3a3b-4c3e-9a51-7f6d2e1c0a11", startedAt: new Date(NOW - 30_000), durationMs: 30_000 });
    expect(parseChunkHeaders(headers({ "content-type": "audio/webm;codecs=opus" }), NOW)).not.toHaveProperty("error");
  });

  it("refuses another type, a missing or bad id, a time in the future, a bad duration, a declared size too large", () => {
    expect(parseChunkHeaders(headers({ "content-type": "audio/mp4" }), NOW)).toMatchObject({ status: 415 });
    expect(parseChunkHeaders(headers({ "content-type": null }), NOW)).toMatchObject({ status: 415 });
    expect(parseChunkHeaders(headers({ "x-audio-chunk-id": "../../x" }), NOW)).toMatchObject({ status: 400 });
    expect(parseChunkHeaders(headers({ "x-audio-started-at": new Date(NOW + 3_600_000).toISOString() }), NOW)).toMatchObject({ status: 400 });
    expect(parseChunkHeaders(headers({ "x-audio-started-at": "yesterday" }), NOW)).toMatchObject({ status: 400 });
    expect(parseChunkHeaders(headers({ "x-audio-duration-ms": "1.5" }), NOW)).toMatchObject({ status: 400 });
    expect(parseChunkHeaders(headers({ "x-audio-duration-ms": String(11 * 60_000) }), NOW)).toMatchObject({ status: 400 });
    expect(parseChunkHeaders(headers({ "content-length": String(MAX_CHUNK_BYTES + 1) }), NOW)).toMatchObject({ status: 413 });
  });

  it("the body must be WebM (EBML magic), not empty, not too large", () => {
    const ok = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    expect(checkChunkBody(ok)).toBeNull();
    expect(checkChunkBody(new Uint8Array(0))).toMatchObject({ status: 400 });
    expect(checkChunkBody(new TextEncoder().encode("RIFF....WAVE"))).toMatchObject({ status: 415 });
    const big = new Uint8Array(MAX_CHUNK_BYTES + 1);
    big.set([0x1a, 0x45, 0xdf, 0xa3]);
    expect(checkChunkBody(big)).toMatchObject({ status: 413 });
  });

  it("only the starter, only a real meeting, only while it runs plus a short grace", () => {
    const live = { started_by: "u1", status: "live", ended_at: null };
    expect(mayUpload(live, "u1", NOW)).toBeNull();
    expect(mayUpload(live, "u2", NOW)).toMatchObject({ status: 403 });
    expect(mayUpload({ ...live, started_by: null }, "u1", NOW)).toMatchObject({ status: 403 });
    expect(mayUpload({ ...live, is_test: true }, "u1", NOW)).toMatchObject({ status: 409, error: "test_meeting" });
    expect(mayUpload({ ...live, status: "ending" }, "u1", NOW)).toBeNull();
    const ended = (ago: number) => ({ started_by: "u1", status: "done", ended_at: new Date(NOW - ago).toISOString() });
    expect(mayUpload(ended(60_000), "u1", NOW)).toBeNull();
    expect(mayUpload(ended(END_GRACE_MS + 1), "u1", NOW)).toMatchObject({ status: 409 });
    expect(mayUpload({ started_by: "u1", status: "abandoned", ended_at: null }, "u1", NOW)).toMatchObject({ status: 409 });
  });
});

describe("the recorder's call mix", () => {
  it("the limiter curve gives what mixBlocks gives the transcription", () => {
    const curve = limiterCurve(4001);
    // The shaper's input is the sum halved (x = sum / 2): curve index for x.
    const shaped = (sum: number) => curve[Math.round(((sum / 2 + 1) / 2) * (curve.length - 1))];
    for (const [mic, call] of [
      [0, 0],
      [0.3, 0.2],
      [0.9, 0.9],
      [-1, -0.8],
    ]) {
      const expected = mixBlocks(new Float32Array([mic]), new Float32Array([call]))[0];
      expect(shaped(0.7 * (mic + call))).toBeCloseTo(expected, 2);
    }
    expect(curve[(curve.length - 1) / 2]).toBe(0);
    expect(Math.max(...curve)).toBeLessThanOrEqual(1);
    expect(softLimit(0.5)).toBe(0.5);
  });
});
