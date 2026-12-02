// The live page's transcript as turns, and the short quotes that tell an unnamed voice apart.
// Pure and client-safe: the page keeps the diarized runs it has seen (from the stream, seeded by
// the server's recent ones on load) and derives everything shown from them.

import type { MergeIn, SegmentIn } from "@/lib/segments/types";

/**
 * A voice's label before it has a name: "Talare n", where n counts voices across the WHOLE
 * meeting (lib/names/speakers.ts numbers them in first-heard order). ElevenLabs restarts its own
 * labels on every session (Pausa, a reconnect, the hourly rollover), so its `speaker_0` of a later
 * session must never show as a second "Talare 1".
 */
export function speakerLabelText(raw: string, meetingNo: number): string {
  return raw === "unknown" ? "Okänd talare" : `Talare ${meetingNo}`;
}

/** One diarized run as the page keeps it. `order`: when it was heard (for sorting, ms). */
export interface HeardRun {
  elSessionId: string;
  segmentIndex: number;
  runIndex: number;
  speaker: string;
  text: string;
  order: number;
  /** Drift guard (0088): re-heard in the meeting's language after it drifted ("rättad"). */
  corrected?: boolean;
}

/** A run the server read back (recent transcript, oldest first), speaker resolved through merges. */
export type RecentRun = Pick<SegmentIn, "elSessionId" | "segmentIndex" | "runIndex" | "speaker" | "text">;

export interface Turn {
  key: string;
  elSessionId: string;
  speaker: string;
  text: string;
  /** One of its runs was re-heard (drift guard). */
  corrected?: boolean;
}

/** The runs the page keeps at most (a few minutes of talk): enough for turns and quotes. */
export const MAX_RUNS = 240;

export const runKey = (r: Pick<HeardRun, "elSessionId" | "segmentIndex" | "runIndex">) => `${r.elSessionId}:${r.segmentIndex}:${r.runIndex}`;

/**
 * Add runs (from the stream or the server) to the ones kept: each run once (resending is safe),
 * a known run keeps its first `order` but takes the newer speaker (a merge resolved on the
 * server), oldest first, at most MAX_RUNS.
 */
export function addRuns(kept: HeardRun[], runs: (RecentRun & { order: number })[]): HeardRun[] {
  const byKey = new Map(kept.map((r) => [runKey(r), r]));
  let changed = false;
  for (const r of runs) {
    const text = r.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const key = runKey(r);
    const prev = byKey.get(key);
    if (prev) {
      if (prev.speaker !== r.speaker) {
        byKey.set(key, { ...prev, speaker: r.speaker });
        changed = true;
      }
      continue;
    }
    byKey.set(key, { elSessionId: r.elSessionId, segmentIndex: r.segmentIndex, runIndex: r.runIndex, speaker: r.speaker, text, order: r.order });
    changed = true;
  }
  if (!changed) return kept;
  return [...byKey.values()]
    .sort((a, b) => a.order - b.order || a.segmentIndex - b.segmentIndex || a.runIndex - b.runIndex)
    .slice(-MAX_RUNS);
}

/** A merge from the stream: `from` labels of that session now mean `into` (applied to kept runs). */
export function applyMerge(kept: HeardRun[], merge: MergeIn): HeardRun[] {
  const from = new Set(merge.from);
  if (!kept.some((r) => r.elSessionId === merge.elSessionId && from.has(r.speaker))) return kept;
  return kept.map((r) => (r.elSessionId === merge.elSessionId && from.has(r.speaker) ? { ...r, speaker: merge.into } : r));
}

/**
 * Drift guard (0088): lines the server re-heard in the meeting's language replace what the stream
 * heard, marked `corrected`. Unknown keys (scrolled out of the kept runs) are ignored; the same
 * correction twice changes nothing (the same array comes back).
 */
export function applyCorrections(kept: HeardRun[], corrections: Pick<HeardRun, "elSessionId" | "segmentIndex" | "runIndex" | "text">[]): HeardRun[] {
  if (!corrections.length) return kept;
  const byKey = new Map(corrections.map((c) => [runKey(c), c.text.replace(/\s+/g, " ").trim()]));
  let changed = false;
  const next = kept.map((r) => {
    const text = byKey.get(runKey(r));
    if (!text || (r.corrected && r.text === text)) return r;
    changed = true;
    return { ...r, text, corrected: true };
  });
  return changed ? next : kept;
}

/** Consecutive runs of the same voice become one turn; the newest last, at most `max`. */
export function toTurns(runs: HeardRun[], max = 30): Turn[] {
  const turns: Turn[] = [];
  for (const r of runs) {
    const last = turns.at(-1);
    if (last && last.elSessionId === r.elSessionId && last.speaker === r.speaker) {
      last.text = `${last.text} ${r.text}`;
      if (r.corrected) last.corrected = true;
      continue;
    }
    turns.push({ key: runKey(r), elSessionId: r.elSessionId, speaker: r.speaker, text: r.text, ...(r.corrected ? { corrected: true } : {}) });
  }
  return turns.slice(-max);
}

export const QUOTE_MAX_CHARS = 90;
/** Shorter than this says too little to recognise anyone ("Ja.", "Okej, bra."). */
const QUOTE_MIN_CHARS = 16;

/** Cut at a word boundary to at most `max` characters, with "…" when cut. */
function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "")}…`;
}

/**
 * What a voice actually said, so the room can tell who it is: its longest recent sentences
 * (each at most QUOTE_MAX_CHARS, cut at a word with "…"), at most `count`, newest first.
 * From the last 12 sentences of that voice only, so a quote is from the last few minutes.
 * Keyed by `${elSessionId}::${speaker}`.
 */
export function speakerQuotes(runs: HeardRun[], count = 2): Map<string, string[]> {
  const sentences = new Map<string, string[]>();
  for (const r of runs) {
    const key = `${r.elSessionId}::${r.speaker}`;
    const list = sentences.get(key) ?? [];
    for (const s of r.text.split(/(?<=[.!?…])\s+/)) {
      const clean = s.trim();
      if (clean) list.push(clean);
    }
    sentences.set(key, list);
  }
  const out = new Map<string, string[]>();
  for (const [key, list] of sentences) {
    const recent = list.slice(-12).map((s, i) => ({ s: clip(s, QUOTE_MAX_CHARS), i, len: Math.min(s.length, QUOTE_MAX_CHARS) }));
    const seen = new Set<string>();
    const picked = recent
      .filter((x) => x.len >= QUOTE_MIN_CHARS)
      .sort((a, b) => b.len - a.len || b.i - a.i)
      .filter((x) => {
        const k = x.s.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, count)
      .sort((a, b) => b.i - a.i)
      .map((x) => x.s);
    // Nothing long enough: the longest thing they said, so there is still something to go on.
    if (!picked.length && recent.length) picked.push([...recent].sort((a, b) => b.len - a.len || b.i - a.i)[0].s);
    out.set(key, picked);
  }
  return out;
}
