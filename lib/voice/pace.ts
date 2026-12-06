// Röster: the word cursor of Konto → "Din röst". While the person reads the four sentences aloud,
// the word they are on lights up. On-device only: the mic's loudness (RMS of the samples the
// browser already has) says *whether* someone is speaking, never *what*; no speech recognition,
// nothing sent anywhere. The cursor moves at a natural reading pace while voice is heard and
// stops when it is quiet. It never leaves its sentence: at the end it waits for the reader's
// pause, and a reader who is faster (done, and quiet, with most of the sentence lit) is caught up
// at once. Pure and time-injected, so it is unit-tested (pace.test.ts) with level frames.

import { VOICED_RMS } from "@/lib/audio/channels";

/** Reading time of one word: a base plus a little per letter (long words take longer). */
export const WORD_BASE_MS = 140;
export const WORD_LETTER_MS = 48;
/** A short dip in the voice (between syllables, a plosive) is still speaking. */
export const HANGOVER_MS = 220;
/** At the sentence's end: quiet this long and the sentence is done. */
export const END_PAUSE_MS = 450;
/** At the end and the voice goes on (a slower reader, or a noisy room): done after this anyway. */
export const HOLD_MAX_MS = 1800;
/** A faster reader: this much of the sentence lit, then quiet this long → the rest lights at once. */
export const SNAP_SHARE = 0.65;
export const SNAP_PAUSE_MS = 800;
/** How much faster than reading the rest of a caught-up sentence lights. */
export const FLUSH_SPEED = 8;
/** Voice is louder than the room's floor by this factor (and at least VOICED_RMS). */
export const FLOOR_FACTOR = 3;
/** The floor is the quietest moment of the last one to two windows of this length. */
export const FLOOR_WINDOW_MS = 1500;
/** The floor never rises above this: a loud, steady talker is never taken for the room. */
export const FLOOR_MAX = 0.015;
/** A tab in the background hands over one long frame: never count more than this at once. */
export const MAX_FRAME_MS = 250;

/** A sentence's words and when each one ends, in ms of reading. */
export interface SentencePlan {
  words: string[];
  ends: number[];
  total: number;
}

export interface PaceState {
  /** The sentence being read; the number of sentences once all are done. */
  sentence: number;
  /** Ms of reading credited in this sentence. */
  progress: number;
  /** Ms since voice was last heard (large before any). */
  sinceVoice: number;
  /** Ms of voice heard while waiting at the end. */
  held: number;
  /** Caught up: the rest of the sentence lights quickly. */
  flushing: boolean;
  /** Voice heard at least once. */
  heard: boolean;
  /** The room's floor: quietest RMS of this window and of the last. */
  windowMin: number;
  lastMin: number;
  windowMs: number;
}

export function wordMs(word: string): number {
  const letters = word.replace(/[^\p{L}\p{N}]/gu, "").length;
  return WORD_BASE_MS + letters * WORD_LETTER_MS;
}

/** A sentence's words; a lone dash or other mark rides with the word before it (it is not read). */
export function splitWords(text: string): string[] {
  const out: string[] = [];
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (out.length && !/[\p{L}\p{N}]/u.test(w)) out[out.length - 1] += ` ${w}`;
    else out.push(w);
  }
  return out;
}

export function planSentence(text: string): SentencePlan {
  const words = splitWords(text);
  const ends: number[] = [];
  let acc = 0;
  for (const w of words) {
    acc += wordMs(w);
    ends.push(acc);
  }
  return { words, ends, total: acc };
}

export function initialPace(): PaceState {
  return { sentence: 0, progress: 0, sinceVoice: 1e9, held: 0, flushing: false, heard: false, windowMin: Infinity, lastMin: Infinity, windowMs: 0 };
}

/** The level that counts as voice now. */
export function voiceThreshold(state: Pick<PaceState, "windowMin" | "lastMin">): number {
  // Until one window has passed there is no floor yet: the fixed bar alone.
  if (!Number.isFinite(state.lastMin)) return VOICED_RMS;
  const floor = Math.min(FLOOR_MAX, state.windowMin, state.lastMin);
  return Math.max(VOICED_RMS, floor * FLOOR_FACTOR);
}

/** One frame: `level` is the RMS of the mic's samples (0–1), `dt` the ms since the last frame. */
export function stepPace(state: PaceState, plans: SentencePlan[], frame: { level: number; dt: number }): PaceState {
  if (state.sentence >= plans.length) return state;
  const dt = Math.max(0, Math.min(MAX_FRAME_MS, frame.dt));
  const voiced = frame.level >= voiceThreshold(state);

  // The floor: the quietest frame of the current window, kept for one more window after it.
  let { windowMin, lastMin, windowMs } = state;
  windowMin = Math.min(windowMin, frame.level);
  windowMs += dt;
  if (windowMs >= FLOOR_WINDOW_MS) {
    lastMin = windowMin;
    windowMin = Infinity;
    windowMs = 0;
  }

  const sinceVoice = voiced ? 0 : state.sinceVoice + dt;
  const speaking = sinceVoice < HANGOVER_MS;
  const plan = plans[state.sentence];
  let { progress, held, flushing } = state;

  if (flushing) progress = Math.min(plan.total, progress + dt * FLUSH_SPEED);
  else if (speaking) progress = Math.min(plan.total, progress + dt);

  let done = false;
  if (progress >= plan.total) {
    if (flushing) done = true;
    else {
      if (speaking) held += dt;
      done = sinceVoice >= END_PAUSE_MS || held >= HOLD_MAX_MS;
    }
  } else if (!flushing && progress >= SNAP_SHARE * plan.total && sinceVoice >= SNAP_PAUSE_MS) {
    flushing = true;
  }

  const next = { ...state, sinceVoice, heard: state.heard || voiced, windowMin, lastMin, windowMs };
  if (done) return { ...next, sentence: state.sentence + 1, progress: 0, held: 0, flushing: false };
  return { ...next, progress, held, flushing };
}

/** The word being read in the active sentence (its length once every word is lit). */
export function wordIndex(state: PaceState, plans: SentencePlan[]): number {
  const plan = plans[state.sentence];
  if (!plan) return 0;
  const i = plan.ends.findIndex((end) => state.progress < end);
  return i === -1 ? plan.words.length : i;
}
