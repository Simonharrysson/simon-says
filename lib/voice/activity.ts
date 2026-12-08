// Röster: is the person reading aloud right now? From the mic's loudness only (RMS of the samples
// the browser already has), on this device: it says *whether* someone speaks, never *what*. Konto →
// "Din röst" uses it for the voice orb, to notice a live transcript that no longer follows (voice
// but no words), for "Klar" (enough voice), and to refuse a sample with too little voice before
// it is sent. Never to move the reading on: only words heard do (lib/voice/follow.ts). Pure and
// time-injected (activity.test.ts).

import { VOICED_RMS } from "@/lib/audio/channels";
import { splitWords } from "./follow";

/** Reading time of one word: a base plus a little per letter (long words take longer). */
export const WORD_BASE_MS = 140;
export const WORD_LETTER_MS = 48;
/** A short dip in the voice (between syllables, a plosive) is still speaking. */
export const HANGOVER_MS = 220;
/** Voice is louder than the room's floor by this factor (and at least VOICED_RMS). */
export const FLOOR_FACTOR = 3;
/** The floor is the quietest moment of the last one to two windows of this length. */
export const FLOOR_WINDOW_MS = 1500;
/** The floor never rises above this: a loud, steady talker is never taken for the room. */
export const FLOOR_MAX = 0.015;
/** A tab in the background hands over one long frame: never count more than this at once. */
export const MAX_FRAME_MS = 250;

/** How long a sentence takes to read at a natural pace, in ms (about 2.5 words a second): the sentences must fit the time (activity.test.ts). */
export function readingMs(text: string): number {
  return splitWords(text).reduce((ms, w) => ms + WORD_BASE_MS + w.replace(/[^\p{L}\p{N}]/gu, "").length * WORD_LETTER_MS, 0);
}

export interface Activity {
  /** Ms since voice was last heard (large before any). */
  sinceVoice: number;
  /** Ms of voice heard in all (dips shorter than the hangover count). */
  voicedMs: number;
  /** The room's floor: quietest RMS of this window and of the last. */
  windowMin: number;
  lastMin: number;
  windowMs: number;
}

export function initialActivity(): Activity {
  return { sinceVoice: 1e9, voicedMs: 0, windowMin: Infinity, lastMin: Infinity, windowMs: 0 };
}

/** The level that counts as voice now. */
export function voiceThreshold(state: Pick<Activity, "windowMin" | "lastMin">): number {
  // Until one window has passed there is no floor yet: the fixed bar alone.
  if (!Number.isFinite(state.lastMin)) return VOICED_RMS;
  const floor = Math.min(FLOOR_MAX, state.windowMin, state.lastMin);
  return Math.max(VOICED_RMS, floor * FLOOR_FACTOR);
}

/** One frame: `level` is the RMS of the mic's samples (0–1), `dt` the ms since the last frame. */
export function stepActivity(state: Activity, frame: { level: number; dt: number }): Activity {
  const dt = Math.max(0, Math.min(MAX_FRAME_MS, frame.dt));
  const voiced = frame.level >= voiceThreshold(state);
  let { windowMin, lastMin, windowMs } = state;
  windowMin = Math.min(windowMin, frame.level);
  windowMs += dt;
  if (windowMs >= FLOOR_WINDOW_MS) {
    lastMin = windowMin;
    windowMin = Infinity;
    windowMs = 0;
  }
  const sinceVoice = voiced ? 0 : state.sinceVoice + dt;
  const voicedMs = state.voicedMs + (sinceVoice < HANGOVER_MS ? dt : 0);
  return { sinceVoice, voicedMs, windowMin, lastMin, windowMs };
}

/** Read on this long after the last sentence is done, and the recording stops by itself. */
export const STOP_AFTER_READ_MS = 900;

/**
 * "Klar" is open: long enough, and enough voice to learn from (`voicedMs` null: it could not be
 * measured, the time alone). The same bar the page refuses a recording below, so a finished
 * recording is never then turned away.
 */
export function canFinish(r: { elapsedMs: number; minMs: number; voicedMs: number | null; minVoicedMs: number }): boolean {
  return r.elapsedMs >= r.minMs && (r.voicedMs === null || r.voicedMs >= r.minVoicedMs);
}

/** Stop by itself: at the end of the time, or shortly after the last sentence once it can finish. */
export function shouldStop(r: { elapsedMs: number; maxMs: number; minMs: number; voicedMs: number | null; minVoicedMs: number; allReadForMs: number | null }): boolean {
  if (r.elapsedMs >= r.maxMs) return true;
  return r.allReadForMs !== null && r.allReadForMs >= STOP_AFTER_READ_MS && canFinish(r);
}

/** Quiet this long on the last sentence: the reader is probably done. */
export const POINT_TO_FINISH_MS = 2000;

/**
 * Point to "Klar" (a hint, never a move on): the reader is on the last sentence, has gone quiet,
 * and the recording can finish. Its last word may not have been heard (misheard, or lost), so the
 * mark would wait there until the time runs out; the hint says what to do instead.
 */
export function pointToFinish(r: { onLast: boolean; finishable: boolean; sinceVoiceMs: number }): boolean {
  return r.onLast && r.finishable && r.sinceVoiceMs >= POINT_TO_FINISH_MS;
}
