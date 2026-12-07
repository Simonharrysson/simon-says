// Röster's per-line scoring (0106), the pure parts: which lines a chunk scores, cutting a line's
// audio out of the chunks by their browser times, and the best enrolled voice for it. The job that
// runs them is lib/voice/jobs.ts; pick.test.ts tests these.

import { MATCH_CONFIDENCE, type VoiceTurn } from "./align";
import { VOICE_OVER_HUMAN } from "./precedence";
import { cosine, cosineToPercent, MATCH_COSINE, SAMPLE_RATE, SUGGEST_COSINE } from "./score";

/** Lines shorter than this are not scored (too little voice to say anything; measured 2026-12-07). */
export const MIN_LINE_MS = 1500;
/** Longer lines are scored on their middle this long (more adds nothing and costs time). */
export const MAX_LINE_MS = 20_000;
/** A line longer than this is not a transcript line (ElevenLabs commits within seconds): skipped. */
export const MAX_SOURCE_LINE_MS = 10 * 60_000;
/** At most this many lines of one chunk are scored, and at most this much audio in all: a chunk is
 *  ~30 s, so these are far above any real one and bound the work a crafted one can ask for. */
export const MAX_LINES_PER_CHUNK = 40;
export const MAX_SCORED_MS_PER_CHUNK = 120_000;

export interface ScoredLine {
  key: string;
  startMs: number;
  endMs: number;
}

/**
 * The lines a chunk scores: those with a browser time (wall_start_at, the chunk's own clock) that
 * start inside it and last at least MIN_LINE_MS. A line without one is never scored: its place is
 * off by seconds.
 */
export function linesForChunk(
  chunkStartMs: number,
  chunkMs: number,
  segs: { el_session_id: string; segment_index: number; run_index?: number | null; start_ms: number; end_ms?: number | null; wall_start_at?: string | null }[],
): ScoredLine[] {
  const out: ScoredLine[] = [];
  for (const s of segs) {
    if (!s.wall_start_at) continue;
    const startMs = Date.parse(s.wall_start_at);
    const dur = Number(s.end_ms ?? s.start_ms) - Number(s.start_ms);
    if (!Number.isFinite(startMs) || !Number.isFinite(dur) || dur < MIN_LINE_MS || dur > MAX_SOURCE_LINE_MS) continue;
    if (startMs < chunkStartMs || startMs >= chunkStartMs + chunkMs) continue;
    out.push({ key: `${s.el_session_id}:${s.segment_index}:${s.run_index ?? 0}`, startMs, endMs: startMs + dur });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** A line's scored length (its middle MAX_LINE_MS at most). */
const scoredMs = (l: { startMs: number; endMs: number }) => Math.min(MAX_LINE_MS, l.endMs - l.startMs);

/**
 * The lines of a chunk that are scored: in time order, until MAX_LINES_PER_CHUNK lines or
 * MAX_SCORED_MS_PER_CHUNK of audio. The rest are left unnamed (a voice is never guessed for them).
 */
export function capLines<T extends { startMs: number; endMs: number }>(lines: T[]): T[] {
  const out: T[] = [];
  let ms = 0;
  for (const l of lines) {
    if (out.length >= MAX_LINES_PER_CHUNK || ms + scoredMs(l) > MAX_SCORED_MS_PER_CHUNK) break;
    out.push(l);
    ms += scoredMs(l);
  }
  return out;
}

/** Decoded audio of one chunk, placed on the browser's clock. */
export interface PlacedAudio {
  startMs: number;
  pcm: Float32Array;
}

/**
 * A line's audio, cut from the chunks by time (the middle MAX_LINE_MS of a longer line). A line that
 * runs past its chunk takes the rest from the next one. Only the audio there is: a part no chunk
 * covers (the next chunk missing, the recording paused) is left out, never filled with silence.
 * Null when less than MIN_LINE_MS of it is in the audio.
 */
export function cutLine(audio: PlacedAudio[], line: { startMs: number; endMs: number }): Float32Array | null {
  let a = line.startMs;
  let b = line.endMs;
  if (b - a > MAX_LINE_MS) {
    a += Math.floor((b - a - MAX_LINE_MS) / 2);
    b = a + MAX_LINE_MS;
  }
  const n = Math.round(((b - a) / 1000) * SAMPLE_RATE);
  const out = new Float32Array(n);
  const filled = new Uint8Array(n);
  for (const c of [...audio].sort((x, y) => x.startMs - y.startMs)) {
    const offset = Math.round(((c.startMs - a) / 1000) * SAMPLE_RATE); // where the chunk starts in `out`
    const from = Math.max(0, offset);
    const to = Math.min(n, offset + c.pcm.length);
    for (let i = from; i < to; i++) {
      if (filled[i]) continue; // the earlier chunk wins where two overlap (the recorder's rotation)
      out[i] = c.pcm[i - offset];
      filled[i] = 1;
    }
  }
  let have = 0;
  for (const f of filled) have += f;
  if (have < (MIN_LINE_MS / 1000) * SAMPLE_RATE) return null;
  if (have === n) return out;
  const kept = new Float32Array(have);
  for (let i = 0, j = 0; i < n; i++) if (filled[i]) kept[j++] = out[i];
  return kept;
}

export interface Candidate {
  userId: string;
  print: Float32Array;
}

/**
 * With more voices to pick from, the best of them clears a fixed bar by chance more often (a guest
 * is compared with every enrolled member). The bar rises with the number of candidates: the
 * measured 0.45 for up to four, then +0.02 for each doubling (50 voices: ~0.52). The suggestion bar
 * moves with it.
 */
export function barShift(candidates: number): number {
  return 0.02 * Math.max(0, Math.log2(Math.max(1, candidates)) - 2);
}
/** A match also needs this lead over the second-best voice (two similar voices: only a suggestion). */
export const MATCH_MARGIN = 0.08;
/** A line's voice may overrule a person's naming (precedence.ts, VOICE_OVER_HUMAN) only with this lead. */
export const OVER_HUMAN_MARGIN = 0.15;

/**
 * The enrolled voice closest to a line's embedding, as a turn of that line on the 0–100 scale, or
 * null below the suggestion bar (or nobody to compare with). Exclusive: one voice per line. The
 * scale is shifted by barShift, so 70 always means "over this meeting's bar"; without MATCH_MARGIN
 * over the second-best voice it is at most a suggestion (69), and without OVER_HUMAN_MARGIN never
 * sure enough to overrule a person (below VOICE_OVER_HUMAN). One candidate has no second.
 */
export function bestTurn(line: { key?: string; startMs: number; endMs: number }, emb: ArrayLike<number>, candidates: Candidate[]): VoiceTurn | null {
  let best: { userId: string; cos: number } | null = null;
  let second = -Infinity;
  for (const c of candidates) {
    const cos = cosine(emb, c.print);
    if (!best || cos > best.cos || (cos === best.cos && c.userId < best.userId)) {
      if (best) second = Math.max(second, best.cos);
      best = { userId: c.userId, cos };
    } else second = Math.max(second, cos);
  }
  if (!best) return null;
  const shifted = best.cos - barShift(candidates.length);
  if (shifted < SUGGEST_COSINE) return null;
  const margin = best.cos - second;
  let confidence = cosineToPercent(shifted);
  if (margin < MATCH_MARGIN) confidence = Math.min(confidence, MATCH_CONFIDENCE - 1);
  if (margin < OVER_HUMAN_MARGIN) confidence = Math.min(confidence, VOICE_OVER_HUMAN - 1);
  return { userId: best.userId, startMs: line.startMs, endMs: line.endMs, confidence, ...(line.key ? { lineKey: line.key } : {}) };
}
/** The match bar for this many candidates (for the docs and tests). */
export const matchCosineFor = (candidates: number) => MATCH_COSINE + barShift(candidates);
