// The bench's "prod names" (pure): a private meeting's transcript lines and speaker-name map exactly
// as the notes tick builds them (lib/meetings/tick.ts buildTranscript, spokenLines), recognised
// voices included (Röster, lib/voice/*), so a replay reads the names prod's notes engine read.
//
// Written by `npm run bench-private -- voices` to <meeting>.voices.json next to the export (never
// in the repo); read by `npm run bench -- --names prod`. The plain export (<meeting>.jsonl +
// .expected.json) stays as it was, so old runs still replay.
//
// Two things differ from the plain export, both as prod does them:
// - labels are the raw `S<n>-<label>` (prod's blocks; the plain export followed merges);
// - the map holds the label names by precedence (a person's naming, a recognised voice, the name
//   round; never a guess) and, for lines whose own voice names someone else, time ranges
//   (`S1-speaker_3 12:31–12:58`). Prod writes those ranges as HH:MM:SS; the replay's blocks print
//   MM:SS, so the ranges are rewritten to the replay's clock.

import { buildTranscript, spokenLines, type SegmentRead, type SessionRead, type SpeakerRead } from "@/lib/meetings/tick";
import type { MeetingVoices } from "@/lib/voice/lines";
import { isUserOwner } from "@/lib/privat/owner";
import type { Line } from "./notes-run";
import { mmss } from "./notes-run";
import type { Gold } from "./bench-gold";

export const VOICES_VERSION = 1;

/** One transcript line as prod's notes engine reads it, and who the precedence says said it. */
export interface VoicesLine extends Line {
  /** The segment's key (`<session>:<segment>:<run>`). */
  key: string;
  /** The line's name (spokenLines), null when it shows a label. */
  name: string | null;
  /** Who said it is certain (spokenLines: a person's naming, the line's own voice ≥ 85, …). */
  certain: boolean;
  /** How the line's name came about: "own" (its own voice ≥ 70), "label" (any other name), null. */
  voice: "own" | null;
  /** The line's own voice confidence when it has one (match or suggestion). */
  confidence: number | null;
}

export interface VoicesFile {
  version: typeof VOICES_VERSION;
  kind: "prod-names";
  lines: VoicesLine[];
  speakerNames: Record<string, string>;
}

/** `HH:MM:SS` (lib/docs/transcript.ts formatTimestamp) → the replay's `MM:SS` (notes-run mmss). */
export function toReplayClock(ts: string): string {
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec(ts);
  if (!m) return ts;
  return mmss((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
}

/** The map's time-range keys (`<label> HH:MM:SS–HH:MM:SS`) on the replay's clock; other keys as they are. */
export function replayNames(names: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, name] of Object.entries(names)) {
    const m = /^(\S+) (\d+:\d{2}:\d{2})–(\d+:\d{2}:\d{2})$/.exec(key);
    out[m ? `${m[1]} ${toReplayClock(m[2])}–${toReplayClock(m[3])}` : key] = name;
  }
  return out;
}

const segKey = (s: SegmentRead) => `${s.el_session_id}:${s.segment_index}:${s.run_index}`;

/**
 * The meeting's lines and map as the tick builds them. `segments` as the tick loads them (with a
 * tick_no; end_ms and wall_start_at for the voices), `voices` from lib/voice/read.ts.
 */
export function prodNames(segments: SegmentRead[], sessions: SessionRead[], speakers: SpeakerRead[], voices: MeetingVoices): VoicesFile {
  const assigned = segments.filter((s) => s.tick_no !== null);
  const { blocks, speakerNames } = buildTranscript(assigned, sessions, speakers, voices);
  // The final pass reads every line (lib/meetings/tick.ts, 0090): none counts as written.
  const spoken = spokenLines(
    assigned.map((s) => ({ ...s, transcript_written_at: null })),
    sessions,
    speakers,
    voices,
  );
  const bySeg = new Map(assigned.map((s) => [segKey(s), s]));
  // The blocks' order and labels are the tick's; the spoken lines follow the same order.
  const raw = blocks.flatMap((b) => b.split("\n"));
  if (raw.length !== spoken.length) throw new Error(`prodNames: ${raw.length} block lines ≠ ${spoken.length} spoken lines`);
  const lines: VoicesLine[] = spoken.map((l, i) => {
    const label = /^\[[^\]]+\] (\S+): /.exec(raw[i])?.[1] ?? l.speaker;
    const own = voices.lines.get(l.key);
    const seg = bySeg.get(l.key);
    return {
      speaker: label,
      startMs: Number(seg?.start_ms ?? l.atMs),
      text: l.text.replace(/\s*\n\s*/g, " ").trim(),
      key: l.key,
      name: l.named ? l.speaker : null,
      certain: l.certain,
      voice: own && own.level === "match" && l.named && own.name === l.speaker ? "own" : null,
      confidence: own ? own.confidence : null,
    };
  });
  return { version: VOICES_VERSION, kind: "prod-names", lines, speakerNames: replayNames(speakerNames) };
}

/** The line a gold label was said in: same second as its atMs (the quote's start), else the nearest within 5 s. */
export function goldLine<L extends Pick<Line, "startMs" | "text">>(lines: L[], atMs: number, quote = ""): L | null {
  const sec = Math.floor(atMs / 1000);
  const norm = (s: string) => s.toLocaleLowerCase("sv").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
  const q = norm(quote).slice(0, 20);
  const same = lines.filter((l) => Math.floor(l.startMs / 1000) === sec);
  if (same.length) return same.find((l) => q && norm(l.text).includes(q)) ?? same[0];
  let best: L | null = null;
  for (const l of lines) if (Math.abs(l.startMs - atMs) <= 5000 && (!best || Math.abs(l.startMs - atMs) < Math.abs(best.startMs - atMs))) best = l;
  return best;
}

export interface Coverage {
  /** Gold labels of this category with a line found. */
  found: number;
  total: number;
  /** Their line carries `me`'s name (any certain-enough name: shown, not a guess). */
  named: number;
  /** …and who said it is certain (what owner inference needs). */
  certain: number;
  /** …from the line's own voice. */
  ownVoice: number;
  /** The line carries someone else's name. */
  namedOther: number;
}

/** $0: how many gold commitments' lines carry `me`'s name, mine (my_commitment) and others' (false-positive side). */
export function goldCoverage(gold: Pick<Gold, "items" | "me">, lines: VoicesLine[]): Record<"my_commitment" | "other_commitment", Coverage> {
  const zero = (): Coverage => ({ found: 0, total: 0, named: 0, certain: 0, ownVoice: 0, namedOther: 0 });
  const out = { my_commitment: zero(), other_commitment: zero() };
  for (const item of gold.items) {
    if (item.category !== "my_commitment" && item.category !== "other_commitment") continue;
    const c = out[item.category];
    c.total++;
    if (item.atMs === null || item.atMs === undefined) continue;
    const line = goldLine(lines, item.atMs, item.quote ?? "");
    if (!line) continue;
    c.found++;
    if (line.name && isUserOwner(line.name, gold.me)) {
      c.named++;
      if (line.certain) c.certain++;
      if (line.voice === "own") c.ownVoice++;
    } else if (line.name) c.namedOther++;
  }
  return out;
}
