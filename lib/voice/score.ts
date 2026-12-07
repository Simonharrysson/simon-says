// Röster on our own model (docs/superpowers/plans/2026-12-07-open-voice-id.md): the maths between an
// embedding and what the app shows. Pure, so it is unit-tested (score.test.ts) and runs anywhere.

import { selfTestOutcome, shownConfidence, type SelfTestVerdict } from "./align";
import { MIN_TEST_SPEECH_S } from "./consent";

/** The speaker model's id, stored with each voiceprint (voice_profiles.model, 0105). */
export const VOICE_MODEL = "ecapa-voxceleb-1";
/** Its embedding size. */
export const EMBEDDING_DIM = 192;
/** Its input: mono PCM at this rate. */
export const SAMPLE_RATE = 16_000;

/**
 * The bars, as raw cosine between a line and a voiceprint. Measured on Simon's real meetings
 * (2026-12-07, numbers only): at 0.42–0.45 about 2 % of other people's lines pass (one voiceprint),
 * while 94 % of his own 3–6 s lines and 99 % of longer ones do. MATCH names the line; from SUGGEST
 * up to MATCH the line gets a suggestion ("Simon? Stämmer"), never a name.
 */
export const MATCH_COSINE = 0.45;
export const SUGGEST_COSINE = 0.35;
/** The ends of the shown scale: at or below FLOOR shows 0 %, at or above TOP 100 %. */
export const FLOOR_COSINE = 0.1;
export const TOP_COSINE = 0.75;

/**
 * Cosine → the 0–100 scale the app has always stored and shown (voice_turns.confidence, the bars
 * in align.ts: 70 match, 50 suggest). Monotone and piecewise linear through
 * (FLOOR, 0) (SUGGEST, 50) (MATCH, 70) (TOP, 100), so a shown 70 % means exactly "at the match bar",
 * 50 % "at the suggestion bar", and the number never crosses a bar the cosine did not.
 */
export function cosineToPercent(cos: number): number {
  if (!Number.isFinite(cos)) return 0;
  const pts: [number, number][] = [
    [FLOOR_COSINE, 0],
    [SUGGEST_COSINE, 50],
    [MATCH_COSINE, 70],
    [TOP_COSINE, 100],
  ];
  if (cos <= pts[0][0]) return 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    if (cos < x1) return Math.floor(y0 + ((cos - x0) / (x1 - x0)) * (y1 - y0));
  }
  return 100;
}

export function normalize(v: ArrayLike<number>): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  const s = n > 0 ? 1 / Math.sqrt(n) : 0;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * s;
  return out;
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || !a.length) return 0;
  let d = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? d / Math.sqrt(na * nb) : 0;
}

/** The normalised mean of normalised embeddings: one voiceprint from several windows. */
export function meanEmbedding(es: ArrayLike<number>[]): Float32Array {
  const sum = new Float32Array(EMBEDDING_DIM);
  for (const e of es) {
    const n = normalize(e);
    for (let i = 0; i < EMBEDDING_DIM; i++) sum[i] += n[i];
  }
  return normalize(sum);
}

/** A voiceprint as text (base64 of 192 little-endian float32s), to be encrypted. */
export function encodeVoiceprint(v: Float32Array): string {
  if (v.length !== EMBEDDING_DIM || !v.every(Number.isFinite)) throw new Error("voiceprint: bad vector");
  const buf = Buffer.alloc(EMBEDDING_DIM * 4);
  for (let i = 0; i < EMBEDDING_DIM; i++) buf.writeFloatLE(v[i], i * 4);
  return buf.toString("base64");
}

/** Null when it is not one of ours (an old pyannote voiceprint, anything malformed). */
export function decodeVoiceprint(text: string): Float32Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const buf = Buffer.from(text, "base64");
  if (buf.length !== EMBEDDING_DIM * 4) return null;
  const v = new Float32Array(EMBEDDING_DIM);
  for (let i = 0; i < EMBEDDING_DIM; i++) v[i] = buf.readFloatLE(i * 4);
  return v.every(Number.isFinite) ? v : null;
}

/**
 * Windows to embed for a voiceprint: WINDOW_S long every HOP_S, over the whole recording (a short
 * one is a single window). Their mean is steadier than one long embedding and is compared with
 * lines of a few seconds, as in the 2026-12-07 measurement.
 */
export const WINDOW_S = 4;
export const HOP_S = 2;
export function windows(samples: number, rate = SAMPLE_RATE): [number, number][] {
  const w = WINDOW_S * rate;
  const h = HOP_S * rate;
  if (samples <= w) return samples > 0 ? [[0, samples]] : [];
  const out: [number, number][] = [];
  for (let a = 0; a + w <= samples; a += h) out.push([a, a + w]);
  const last = out[out.length - 1][1];
  if (last < samples) out.push([samples - w, samples]);
  return out;
}

/** A frame counts as speech at this RMS (≈ −40 dBFS) and within 30 dB of the loudest frame. */
const VOICED_RMS = 0.01;
const RELATIVE_DB = 30;
const FRAME_S = 0.03;

/**
 * Seconds of speech in mono PCM: frames of 30 ms loud enough in absolute terms and within 30 dB of
 * the loudest (so a noise floor is not speech). A plain energy measure, enough to tell a read text
 * from a clip of silence or a cough.
 */
export function speechSeconds(pcm: Float32Array, rate = SAMPLE_RATE): number {
  const frame = Math.round(rate * FRAME_S);
  const rms: number[] = [];
  for (let a = 0; a + frame <= pcm.length; a += frame) {
    let s = 0;
    for (let i = a; i < a + frame; i++) s += pcm[i] * pcm[i];
    rms.push(Math.sqrt(s / frame));
  }
  const peak = Math.max(0, ...rms);
  const floor = Math.max(VOICED_RMS, peak * 10 ** (-RELATIVE_DB / 20));
  const voiced = rms.filter((r) => r >= floor).length;
  return Math.round(voiced * FRAME_S * 100) / 100;
}

/** "Testa"'s answer from a cosine and the clip's seconds of speech. */
export function selfTestVerdict(cos: number, speechS: number): SelfTestVerdict {
  if (speechS < MIN_TEST_SPEECH_S) return { outcome: "short" };
  const pct = cosineToPercent(cos);
  return { outcome: selfTestOutcome(pct), confidence: shownConfidence(pct) };
}
