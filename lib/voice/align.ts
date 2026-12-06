// Röster (0081): who said each transcript line, from pyannote's answer for a 30 s audio chunk.
// Pure, so the math is unit-tested (align.test.ts).
//
// Three clocks meet here:
// - a chunk starts at meeting_audio_chunks.started_at (the browser's clock, lib/audio/recorder.ts);
// - a line starts at segments.wall_start_at (the same browser's clock, lib/audio/stream.ts), or,
//   for a line from an older page without it, at meetings.started_at + start_ms (the server's
//   clock plus ElevenLabs' audio time: off by the token mint, the socket opening and any clock
//   skew; the spike measured ~5 s);
// - pyannote's turns are seconds from the start of the chunk file.
// A job's turns are put on the lines' clock by the chunk's start plus one shift per chunk: the
// shift (within ±SEARCH_MS, or ±WALL_SEARCH_MS when the lines have browser times) that makes the
// most of each line's talk fall on a single voice, the one closest to the meeting's previous shift on a tie. The shifted turns are stored (voice_turns),
// and every read gives each line the voice that overlaps it most.

/** pyannote confidence (0–100): at least this names the line. */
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
}

/** A transcript line on the lines' clock (epoch ms). */
export interface LineTime {
  key: string;
  startMs: number;
  endMs: number;
}

// ---------------------------------------------------------------------------------------------
// pyannote's /identify output

interface IdentifySegment {
  speaker?: unknown;
  start?: unknown;
  end?: unknown;
  diarizationSpeaker?: unknown;
  match?: unknown;
}
interface IdentifyVoiceprint {
  speaker?: unknown;
  match?: unknown;
  confidence?: unknown;
}
export interface IdentifyOutput {
  identification?: IdentifySegment[];
  voiceprints?: IdentifyVoiceprint[];
  diarization?: { speaker?: unknown; start?: unknown; end?: unknown }[];
}

/** A turn within the chunk: seconds from its start. */
export interface ChunkTurn {
  userId: string;
  start: number;
  end: number;
  confidence: number;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The chunk's turns of known voices with confidence ≥ SUGGEST. `labels` are the voiceprint labels we
 * sent (user ids): anything else (pyannote's own SPEAKER_xx, an unknown label) is dropped. The
 * confidence comes from voiceprints[] for the diarized speaker the label was matched to (with
 * `threshold: 0` every diarized speaker gets some match, so `match` alone means nothing).
 */
export function turnsFromOutput(output: IdentifyOutput | null | undefined, labels: ReadonlySet<string>): ChunkTurn[] {
  if (!output || typeof output !== "object") return [];
  // diarized speaker → [label, confidence]
  const bySpeaker = new Map<string, { label: string; confidence: number }>();
  for (const v of Array.isArray(output.voiceprints) ? output.voiceprints : []) {
    if (typeof v?.speaker !== "string" || typeof v.match !== "string" || !labels.has(v.match)) continue;
    const conf = v.confidence && typeof v.confidence === "object" ? num((v.confidence as Record<string, unknown>)[v.match]) : null;
    if (conf === null) continue;
    bySpeaker.set(v.speaker, { label: v.match, confidence: conf });
  }
  const out: ChunkTurn[] = [];
  const segs = Array.isArray(output.identification) && output.identification.length ? output.identification : null;
  const source = segs
    ? segs.map((s) => ({ speaker: s.diarizationSpeaker ?? s.speaker, start: s.start, end: s.end }))
    : Array.isArray(output.diarization)
      ? output.diarization
      : [];
  for (const s of source) {
    if (typeof s?.speaker !== "string") continue;
    const m = bySpeaker.get(s.speaker);
    const start = num(s.start);
    const end = num(s.end);
    if (!m || start === null || end === null || end < start || start < 0 || end > 600) continue;
    if (voiceLevel(m.confidence) === null) continue;
    out.push({ userId: m.label, start, end, confidence: Math.round(Math.min(100, Math.max(0, m.confidence))) });
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

// ---------------------------------------------------------------------------------------------
// The shift

/** How far a chunk's turns may be moved to meet lines placed by the meeting's start (no browser time). */
export const SEARCH_MS = 10_000;
/**
 * How far, when the lines have browser times (wall_start_at): the chunk's start is on the same
 * clock, so only the recorder's start-up is left. The purity score can't tell people apart when
 * only some of them are enrolled (it rewards any line under the known voice, whoever said it), so
 * a wide search there slid turns onto other people's lines: a real meeting (2026-12) got shifts
 * of 2.5–10 s on 19 of its 57 chunks while its true offset was ~0, and lost a third of the owner's
 * lines.
 */
export const WALL_SEARCH_MS = 1000;
export const STEP_MS = 250;
/** A shift farther from the prior must win by this much (share of the lines' time) per second. */
const PRIOR_COST_PER_S = 0.004;
/** Less line time than this inside the chunk: nothing to compare, the prior stands. */
const MIN_COMPARE_MS = 3000;

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * The score of a shift: the share of the lines' time inside the (shifted) chunk that a single voice
 * covers, per line. It is highest where pyannote's speech lines up with the transcript's (its
 * silences with the gaps between lines) and its changes of voice fall between lines. Lines only
 * count inside the chunk, so sliding the chunk over lines that belong to its neighbours earns nothing.
 */
function purity(lines: LineTime[], turns: { userId: string; startMs: number; endMs: number }[], w0: number, w1: number): { share: number; inside: number } {
  let covered = 0;
  let inside = 0;
  for (const l of lines) {
    const a = Math.max(l.startMs, w0);
    const b = Math.min(l.endMs, w1);
    if (b <= a) continue;
    inside += b - a;
    const per = new Map<string, number>();
    for (const t of turns) {
      const o = overlap(a, b, t.startMs, t.endMs);
      if (o > 0) per.set(t.userId, (per.get(t.userId) ?? 0) + o);
    }
    let best = 0;
    for (const v of per.values()) best = Math.max(best, v);
    covered += best;
  }
  return { share: inside > 0 ? covered / inside : 0, inside };
}

/**
 * Put a chunk's turns on the lines' clock: chunk start + seconds + the best shift (ms). `lines` are
 * the meeting's lines near the chunk, `chunkMs` its length, `searchMs` how far to look (SEARCH_MS,
 * or WALL_SEARCH_MS for lines with browser times). With nothing to compare (too few lines,
 * or one voice all through and no boundary to line up) the prior wins.
 */
export function chooseShift(chunkStartMs: number, turns: ChunkTurn[], lines: LineTime[], priorMs = 0, chunkMs = 30_000, searchMs = SEARCH_MS): number {
  const reach = Math.max(0, Math.round(searchMs / STEP_MS) * STEP_MS);
  const prior = Math.max(-reach, Math.min(reach, Math.round(priorMs / STEP_MS) * STEP_MS));
  if (!turns.length || !lines.length) return prior;
  const base = turns.map((t) => ({ userId: t.userId, startMs: chunkStartMs + t.start * 1000, endMs: chunkStartMs + t.end * 1000 }));
  const end = Math.max(chunkStartMs + chunkMs, ...base.map((t) => t.endMs));
  let bestShift = prior;
  let bestScore = -Infinity;
  for (let d = -reach; d <= reach; d += STEP_MS) {
    const { share, inside } = purity(lines, base.map((t) => ({ ...t, startMs: t.startMs + d, endMs: t.endMs + d })), chunkStartMs + d, end + d);
    if (inside < MIN_COMPARE_MS) continue;
    const score = share - (Math.abs(d - prior) / 1000) * PRIOR_COST_PER_S;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestShift = d;
    }
  }
  return bestShift;
}

/**
 * The shift for a chunk as the job applies it: ±WALL_SEARCH_MS when most of the lines near it have
 * a browser time (`wall`), else ±SEARCH_MS (lines placed by the meeting's start, or no lines yet:
 * then nothing is compared and the prior stands, within the wide window).
 */
export function chunkShift(chunkStartMs: number, turns: ChunkTurn[], lines: (LineTime & { wall: boolean })[], priorMs = 0, chunkMs = 30_000): number {
  return chooseShift(chunkStartMs, turns, lines.map(({ wall: _w, ...l }) => l), priorMs, chunkMs, shiftWindow(lines));
}

/** How far to search: WALL_SEARCH_MS when a majority of the lines have browser times. */
export function shiftWindow(lines: { wall: boolean }[]): number {
  const wall = lines.filter((l) => l.wall).length;
  return lines.length > 0 && wall * 2 > lines.length ? WALL_SEARCH_MS : SEARCH_MS;
}

/** The chunk's turns on the lines' clock. */
export function placeTurns(chunkStartMs: number, turns: ChunkTurn[], shiftMs: number): VoiceTurn[] {
  return turns.map((t) => ({
    userId: t.userId,
    startMs: Math.round(chunkStartMs + t.start * 1000 + shiftMs),
    endMs: Math.round(chunkStartMs + t.end * 1000 + shiftMs),
    confidence: t.confidence,
  }));
}

/** The shift to try first: the median of the meeting's last few (0 without any). */
export function priorShift(previous: (number | null | undefined)[]): number {
  const xs = previous.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).slice(-5).sort((a, b) => a - b);
  if (!xs.length) return 0;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : Math.round((xs[mid - 1] + xs[mid]) / 2);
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
 * The voice of each line: the user whose turns overlap it most, if they cover at least half of it
 * (a line without duration: if a turn contains its start). Its confidence is that user's best
 * overlapping turn's.
 */
export function voicesForLines(lines: LineTime[], turns: VoiceTurn[]): Map<string, LineVoice> {
  const out = new Map<string, LineVoice>();
  if (!turns.length) return out;
  const sorted = [...turns].sort((a, b) => a.startMs - b.startMs);
  for (const l of lines) {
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
 * Below this much speech in the test clip, pyannote's confidence says nothing about the voice. Found
 * 2026-12-06 (prod scored 16 on ~4 s of the user's own voice; synthetic voices against a full
 * four-sentence voiceprint: 4.7 s → 16, the same as another speaker; 6.2 s → 26; 8.7 s → 90).
 * Set at the lowest length known to work, rounded up.
 */
export const MIN_TEST_SPEECH_S = 9;

/** Seconds of speech in pyannote's answer: the union of its diarized turns (overlap counted once). */
export function speechSeconds(output: IdentifyOutput | null | undefined): number {
  if (!output || typeof output !== "object" || !Array.isArray(output.diarization)) return 0;
  const turns = output.diarization
    .map((d) => [num(d?.start), num(d?.end)] as const)
    .filter((t): t is readonly [number, number] => t[0] !== null && t[1] !== null && t[1] > t[0] && t[0] >= 0)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let to = -Infinity;
  for (const [a, b] of turns) {
    if (b <= to) continue;
    total += b - Math.max(a, to);
    to = b;
  }
  return Math.round(total * 100) / 100;
}

/**
 * The answer the user sees: too little speech is "short" (read the whole text, try again), never a
 * score; otherwise the meeting bars on the exact score, and the score itself only in steps of 10.
 */
export type SelfTestVerdict = { outcome: "short" } | { outcome: SelfTestOutcome; confidence: number };
export function selfTestVerdict(output: IdentifyOutput | null | undefined, label: string): SelfTestVerdict {
  if (speechSeconds(output) < MIN_TEST_SPEECH_S) return { outcome: "short" };
  const confidence = selfConfidence(output, label);
  return { outcome: selfTestOutcome(confidence), confidence: shownConfidence(confidence) };
}

/**
 * How sure pyannote is that the test clip is the voice with this label: the best confidence any of
 * its diarized speakers got for it (0–100, rounded); 0 when the answer has none.
 */
export function selfConfidence(output: IdentifyOutput | null | undefined, label: string): number {
  if (!output || typeof output !== "object" || !Array.isArray(output.voiceprints)) return 0;
  let best = 0;
  for (const v of output.voiceprints) {
    const c = v?.confidence && typeof v.confidence === "object" ? num((v.confidence as Record<string, unknown>)[label]) : null;
    if (c !== null) best = Math.max(best, c);
  }
  return Math.round(Math.min(100, Math.max(0, best)));
}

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
