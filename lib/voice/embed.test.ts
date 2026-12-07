import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeWebmOpus } from "./audio/decode";
import { embed, MODEL_BYTES, MODEL_FILE, MODEL_SHA256 } from "./embed";
import { cosine, cosineToPercent, MATCH_COSINE, meanEmbedding, windows } from "./score";
import { parseWav } from "./wav";

// The Node path (onnxruntime-node + the exported ONNX file) against SpeechBrain's own PyTorch
// encode_batch on the same PCM (fixtures/voice/refs.json, written by scripts/voice-model/export.py).
// Synthetic voices only (macOS `say`).
const fixture = (name: string) => readFileSync(join(process.cwd(), "fixtures", "voice", name));
const wav = (name: string) => parseWav(new Uint8Array(fixture(name)))!;
const refs = JSON.parse(fixture("refs.json").toString("utf8")) as Record<string, number[]>;

describe("the speaker model", () => {
  it("is the pinned file", () => {
    const path = join(process.cwd(), MODEL_FILE);
    expect(statSync(path).size).toBe(MODEL_BYTES);
    expect(createHash("sha256").update(readFileSync(path)).digest("hex")).toBe(MODEL_SHA256);
  });

  it("matches PyTorch (cosine ≥ 0.999) at every length, 1.5 s to 19 s", async () => {
    expect(Object.keys(refs).length).toBeGreaterThanOrEqual(5);
    for (const [name, ref] of Object.entries(refs)) {
      const e = await embed(wav(name));
      expect(e).toHaveLength(192);
      expect(cosine(e, ref), name).toBeGreaterThanOrEqual(0.999);
    }
  }, 60_000);

  it("tells voices apart: the same synthetic voice matches, another does not", async () => {
    const alva = await embed(wav("alva-10s.wav"));
    const daniel = wav("daniel-19s.wav");
    const print = meanEmbedding(await Promise.all(windows(daniel.length).map(([a, b]) => embed(daniel.subarray(a, b)))));
    // Daniel's own 3 s from elsewhere in the reading vs Alva and Fred.
    const own = await embed(daniel.subarray(15 * 16_000, 18 * 16_000));
    expect(cosine(own, print)).toBeGreaterThan(MATCH_COSINE);
    expect(cosineToPercent(cosine(own, print))).toBeGreaterThanOrEqual(70);
    expect(cosine(alva, print)).toBeLessThan(MATCH_COSINE);
    expect(cosine(await embed(wav("fred-3s.wav")), print)).toBeLessThan(MATCH_COSINE);
  }, 60_000);

  it("recognises a voice through the meeting path: a MediaRecorder chunk at 24 kbit/s Opus", async () => {
    // chrome-chunk-1 holds the same synthetic Swedish voice as alva-*.wav (read from other text).
    const pcm = (await decodeWebmOpus(new Uint8Array(fixture("chrome-chunk-1.webm"))))!;
    const alva = wav("alva-10s.wav");
    const print = meanEmbedding(await Promise.all(windows(alva.length).map(([a, b]) => embed(alva.subarray(a, b)))));
    // The chunk's last seconds are the Alva voice (fixtures: 12 s of Alva, 12 s of Fred, 9 s of Alva).
    const tail = await embed(pcm.subarray(pcm.length - 5 * 16_000));
    expect(cosine(tail, print)).toBeGreaterThan(MATCH_COSINE);
  }, 60_000);
});
