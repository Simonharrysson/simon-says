// Live updates (0099_realtime.sql): the database sends a bare signal ("notes changed") on a private
// Realtime channel per meeting, and the page re-reads through the usual API route. Pure helpers
// here (topics, payload check, burst coalescing, fallback timing); the browser side is
// lib/realtime/browser.ts.

/** What changed. Anything else in a payload is ignored. */
export type SignalKind = "notes" | "meeting" | "speakers" | "segments" | "corrections";
const KINDS: readonly SignalKind[] = ["notes", "meeting", "speakers", "segments", "corrections"];

/** The document and the meeting row: anyone who may read the meeting (members, live guests). */
export const meetingTopic = (meetingId: string) => `meeting:${meetingId}`;
/** Speakers, transcript lines, corrections: members only. */
export const liveTopic = (meetingId: string) => `meeting-live:${meetingId}`;

/** The kind in a broadcast payload, or null for anything unexpected. */
export function signalKind(payload: unknown): SignalKind | null {
  const kind = (payload as { kind?: unknown } | null)?.kind;
  return typeof kind === "string" && (KINDS as readonly string[]).includes(kind) ? (kind as SignalKind) : null;
}

/**
 * The fallback poll: slow while the channel is up (a missed signal still shows within it), the
 * old pace while it is down (no worse than before Realtime).
 */
export function fallbackMs(connected: boolean, offlineMs: number, onlineMs = 60_000): number {
  return connected ? Math.max(onlineMs, offlineMs) : offlineMs;
}

interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
  now: () => number;
}
const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (t) => globalThis.clearTimeout(t as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/**
 * One call for a burst of signals: runs `wait` ms after the last one, but never later than
 * `maxWait` after the first (a steady stream of transcript lines still re-reads now and then),
 * and never sooner than `minGap` after the previous run (a calm re-read for noisy kinds).
 */
export function coalesce(fn: () => void, opts: { wait?: number; maxWait?: number; minGap?: number } = {}, timers: Timers = realTimers) {
  const wait = opts.wait ?? 150;
  const maxWait = Math.max(opts.maxWait ?? 1000, wait);
  const minGap = opts.minGap ?? 0;
  let timer: unknown = null;
  let first = 0;
  let lastRun = -Infinity;
  const run = () => {
    timer = null;
    lastRun = timers.now();
    fn();
  };
  return {
    trigger() {
      const now = timers.now();
      if (timer == null) first = now;
      else timers.clearTimeout(timer);
      const due = Math.max(Math.min(now + wait, first + maxWait), lastRun + minGap);
      timer = timers.setTimeout(run, Math.max(0, due - now));
    },
    cancel() {
      if (timer != null) timers.clearTimeout(timer);
      timer = null;
    },
  };
}
