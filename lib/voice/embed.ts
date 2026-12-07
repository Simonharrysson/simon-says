import "server-only";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import type { InferenceSession } from "onnxruntime-node";
import { EMBEDDING_DIM, SAMPLE_RATE } from "./score";

// Röster's speaker model, run in our own function (Vercel, Stockholm): SpeechBrain's ECAPA-TDNN as
// one ONNX file, fbank included (scripts/voice-model/export.py; plan 2026-12-07-open-voice-id.md).
// 16 kHz mono float PCM in, a 192-dim embedding out. Nothing leaves the process: no network, no
// file written, the audio is dropped with the request.
//
// The file is traced into the routes that run it (next.config.ts); onnxruntime-node is loaded only
// when a route first embeds, so a route that never does pays nothing.

export const MODEL_FILE = join("lib", "voice", "model", "ecapa-voxceleb-1.onnx");
/** The exported file (export.py, speechbrain/spkrec-ecapa-voxceleb @ 0f99f2d); embed.test.ts checks it. */
export const MODEL_SHA256 = "fe8924c49220be46afe0a40817cf045575c1a0fa49254ef29568d53c32f6bc7e";
export const MODEL_BYTES = 42_243_445;

/** Shorter than this, an embedding says little; longer is cut (the middle is kept). */
export const MIN_EMBED_SAMPLES = Math.round(0.5 * SAMPLE_RATE);
export const MAX_EMBED_SAMPLES = 30 * SAMPLE_RATE;

let session: Promise<{ ort: typeof import("onnxruntime-node"); s: InferenceSession }> | null = null;

function load() {
  session ??= (async () => {
    const ort = await import("onnxruntime-node");
    const s = await ort.InferenceSession.create(join(process.cwd(), MODEL_FILE), {
      // Vercel gives a function one or two cores; never more threads than that.
      intraOpNumThreads: Math.max(1, Math.min(4, availableParallelism())),
      interOpNumThreads: 1,
      graphOptimizationLevel: "all",
    });
    return { ort, s };
  })().catch((e) => {
    session = null; // a failed load is tried again next time
    throw e;
  });
  return session;
}

/** The embedding of one stretch of speech (not normalised; compare by cosine, lib/voice/score.ts). */
export async function embed(pcm: Float32Array): Promise<Float32Array> {
  if (pcm.length < MIN_EMBED_SAMPLES) throw new Error("embed: too short");
  const x = pcm.length > MAX_EMBED_SAMPLES ? pcm.subarray((pcm.length - MAX_EMBED_SAMPLES) >> 1, ((pcm.length - MAX_EMBED_SAMPLES) >> 1) + MAX_EMBED_SAMPLES) : pcm;
  const { ort, s } = await load();
  // One clip per run: a zero-padded batch would change the sentence normalisation and pooling.
  const out = await s.run({ wav: new ort.Tensor("float32", Float32Array.from(x), [1, x.length]) });
  const e = out.embedding?.data;
  if (!(e instanceof Float32Array) || e.length !== EMBEDDING_DIM || !e.every(Number.isFinite)) throw new Error("embed: bad output");
  return Float32Array.from(e);
}

/** Load the model now (a cron or a route that will embed soon); ms it took, for the log. */
export async function warmUp(): Promise<number> {
  const t = performance.now();
  await load();
  return Math.round(performance.now() - t);
}
