// Röster (0081, 0106): who said each transcript line. Each line with a browser time is scored on its
// own against the enrolled voices (lib/voice/jobs.ts), and its best voice is stored as one turn
// of the line (voice_turns, with its line_key), on the 0–100 scale of lib/voice/score.ts. A read
// gives such a turn to its own line only; an older turn (no line key, pyannote's) goes to the line
// it overlaps most, as before. Pure, so the math is unit-tested (align.test.ts).
//
// Lines and chunks share the browser's clock: a chunk starts at meeting_audio_chunks.started_at
// (lib/audio/recorder.ts), a line at segments.wall_start_at (lib/audio/stream.ts). A line from an
// older page without it is placed at meetings.started_at + start_ms (off by seconds), and is never
// scored, only read.

/** Confidence (0–100, lib/voice/score.ts cosineToPercent): at least this names the line. */
export const MATCH_CONFIDENCE = 70;
/** At least this (and below MATCH) is a suggestion: "Simon? Stämmer". Below: nothing. */
export const SUGGEST_CONFIDENCE = 50;

export type VoiceLevel = "match" | "suggest";

export function voiceLevel(confidence: number): VoiceLevel | null {
  if (!Number.isFinite(confidence)) return null;
  if (confidence >= MATCH_CONFIDENCE) return "match";
  if (confidence >= SUGGEST_CONFIDENCE) return "suggest";
  return null;
}

/** One stretch of a known voice, on the lines' clock (epoch ms). */
export interface VoiceTurn {
  userId: string;
  startMs: number;
  endMs: number;
  confidence: number;
  /** The line this voice was scored on (0106): it belongs to that line only. Absent on older turns. */
  lineKey?: string;
}

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** A transcript line on the lines' clock (epoch ms). */
export interface LineTime {
  key: string;
  startMs: number;
  endMs: number;
}

// ---------------------------------------------------------------------------------------------
// Lines

/** A line's place on the lines' clock: its browser time, else the meeting's start + start_ms. */
export function lineTime(
  seg: { start_ms: number; end_ms?: number | null; wall_start_at?: string | null },
  meetingStartMs: number,
): { startMs: number; endMs: number } {
  const dur = Math.max(0, Number(seg.end_ms ?? seg.start_ms) - Number(seg.start_ms));
  const wall = seg.wall_start_at ? Date.parse(seg.wall_start_at) : NaN;
  const startMs = Number.isFinite(wall) ? wall : meetingStartMs + Number(seg.start_ms);
  return { startMs, endMs: startMs + dur };
}

export interface LineVoice {
  userId: string;
  confidence: number;
  level: VoiceLevel;
  /** ms of the line this voice covers. */
  overlapMs: number;
}

/**
 * The voice of each line. A turn scored on a line (lineKey) is that line's voice, and only its: it
 * never spills onto a neighbour it overlaps. Otherwise (older turns) the user whose turns overlap
 * the line most, if they cover at least half of it (a line without duration: if a turn contains its
 * start); its confidence is that user's best overlapping turn's.
 */
export function voicesForLines(lines: LineTime[], turns: VoiceTurn[]): Map<string, LineVoice> {
  const out = new Map<string, LineVoice>();
  if (!turns.length) return out;
  const own = new Map<string, VoiceTurn>();
  for (const t of turns) {
    if (!t.lineKey) continue;
    const had = own.get(t.lineKey);
    if (!had || t.confidence > had.confidence) own.set(t.lineKey, t);
  }
  const sorted = turns.filter((t) => !t.lineKey).sort((a, b) => a.startMs - b.startMs);
  for (const l of lines) {
    const mine = own.get(l.key);
    if (mine) {
      const level = voiceLevel(mine.confidence);
      if (level) out.set(l.key, { userId: mine.userId, confidence: mine.confidence, level, overlapMs: Math.max(0, l.endMs - l.startMs) });
      continue;
    }
    const dur = l.endMs - l.startMs;
    const per = new Map<string, { ms: number; conf: number }>();
    for (const t of sorted) {
      if (t.startMs > l.endMs) break;
      if (t.endMs < l.startMs) continue;
      const o = dur > 0 ? overlap(l.startMs, l.endMs, t.startMs, t.endMs) : t.startMs <= l.startMs && l.startMs <= t.endMs ? 1 : 0;
      if (o <= 0) continue;
      const p = per.get(t.userId) ?? { ms: 0, conf: 0 };
      per.set(t.userId, { ms: p.ms + o, conf: Math.max(p.conf, t.confidence) });
    }
    let best: [string, { ms: number; conf: number }] | null = null;
    for (const e of per) if (!best || e[1].ms > best[1].ms || (e[1].ms === best[1].ms && e[0] < best[0])) best = e;
    if (!best) continue;
    if (dur > 0 && best[1].ms < dur / 2) continue;
    const level = voiceLevel(best[1].conf);
    if (!level) continue;
    out.set(l.key, { userId: best[0], confidence: best[1].conf, level, overlapMs: best[1].ms });
  }
  return out;
}

/**
 * One voice for a whole ElevenLabs label (the live page's list): the voice of most of the label's
 * talk, if it holds at least DOMINANT_SHARE of it (recognised or not) and DOMINANT_MIN_MS. Labels drift, so a
 * label that two people share gets none (each line keeps its own).
 */
export const DOMINANT_SHARE = 0.6;
export const DOMINANT_MIN_MS = 2000;

export function dominantVoice(
  lineVoices: (LineVoice & { lineMs: number })[],
  /** All of the label's talk, recognised or not (default: the recognised part). */
  labelMs?: number,
): { userId: string; level: VoiceLevel; confidence: number } | null {
  const per = new Map<string, { ms: number; match: boolean; conf: number }>();
  let total = 0;
  for (const v of lineVoices) {
    const ms = Math.max(1, v.lineMs);
    total += ms;
    const p = per.get(v.userId) ?? { ms: 0, match: false, conf: 0 };
    per.set(v.userId, { ms: p.ms + ms, match: p.match || v.level === "match", conf: Math.max(p.conf, v.confidence) });
  }
  let best: [string, { ms: number; match: boolean; conf: number }] | null = null;
  for (const e of per) if (!best || e[1].ms > best[1].ms || (e[1].ms === best[1].ms && e[0] < best[0])) best = e;
  if (!best || best[1].ms < DOMINANT_MIN_MS || best[1].ms < Math.max(total, labelMs ?? 0) * DOMINANT_SHARE) return null;
  return { userId: best[0], level: best[1].match ? "match" : "suggest", confidence: best[1].conf };
}

// ---------------------------------------------------------------------------------------------
// "Testa" (Konto → "Din röst"): one short clip against the user's own voiceprint only

export type SelfTestOutcome = "match" | "near" | "miss";

/**
 * The answer the user sees: too little speech is "short" (read the whole text, try again), never a
 * score; otherwise the meeting bars on the exact score, and the score itself only in steps of 10.
 */
export type SelfTestVerdict = { outcome: "short" } | { outcome: SelfTestOutcome; confidence: number };

/**
 * The score as the user sees it: down to a step of 10 (92 → 90), never the exact number. Down, so
 * it never crosses a band's bar (69 stays "nearly" at 60, not 70).
 */
export function shownConfidence(confidence: number): number {
  return Math.max(0, Math.min(100, Math.floor(confidence / 10) * 10));
}

/** The same bars as a meeting: 70 and up is you, 50–69 nearly, below that not recognised. */
export function selfTestOutcome(confidence: number): SelfTestOutcome {
  const level = voiceLevel(confidence);
  return level === "match" ? "match" : level === "suggest" ? "near" : "miss";
}
