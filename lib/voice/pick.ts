// Röster's per-line scoring (0105), the pure parts: which lines a chunk scores, cutting a line's
// audio out of the chunks by their browser times, and the best enrolled voice for it. The job that
// runs them is lib/voice/jobs.ts; pick.test.ts tests these.

import type { VoiceTurn } from "./align";
import { cosine, cosineToPercent, SAMPLE_RATE, SUGGEST_COSINE } from "./score";

/** Lines shorter than this are not scored (too little voice to say anything; measured 2026-12-07). */
export const MIN_LINE_MS = 1500;
/** Longer lines are scored on their middle this long (more adds nothing and costs time). */
export const MAX_LINE_MS = 20_000;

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
    if (!Number.isFinite(startMs) || !Number.isFinite(dur) || dur < MIN_LINE_MS) continue;
    if (startMs < chunkStartMs || startMs >= chunkStartMs + chunkMs) continue;
    out.push({ key: `${s.el_session_id}:${s.segment_index}:${s.run_index ?? 0}`, startMs, endMs: startMs + dur });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** Decoded audio of one chunk, placed on the browser's clock. */
export interface PlacedAudio {
  startMs: number;
  pcm: Float32Array;
}

/**
 * A line's audio, cut from the chunks by time (the middle MAX_LINE_MS of a longer line). A line that
 * runs past its chunk takes the rest from the next one. Null when less than MIN_LINE_MS of it is in
 * the audio (a chunk missing, the recording paused).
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
  return out;
}

export interface Candidate {
  userId: string;
  print: Float32Array;
}

/**
 * The enrolled voice closest to a line's embedding, as a turn spanning the line on the 0–100 scale,
 * or null below the suggestion bar (or nobody to compare with). Exclusive: one voice per line.
 */
export function bestTurn(line: { startMs: number; endMs: number }, emb: ArrayLike<number>, candidates: Candidate[]): VoiceTurn | null {
  let best: { userId: string; cos: number } | null = null;
  for (const c of candidates) {
    const cos = cosine(emb, c.print);
    if (!best || cos > best.cos || (cos === best.cos && c.userId < best.userId)) best = { userId: c.userId, cos };
  }
  if (!best || best.cos < SUGGEST_COSINE) return null;
  return { userId: best.userId, startMs: line.startMs, endMs: line.endMs, confidence: cosineToPercent(best.cos) };
}
