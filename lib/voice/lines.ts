// Röster: names for transcript lines and for the live page's speakers, from the stored voice turns.
// Pure (no database): lib/voice/read.ts loads the turns and names, tick.ts and speakers.ts apply.

import { dominantVoice, lineTime, voicesForLines, type LineVoice, type VoiceLevel, type VoiceTurn } from "./align";
import type { CallPeople } from "./channel";
import type { VoiceName } from "./precedence";

export interface VoiceUser {
  name: string;
  personId: string | null;
}

export type LineVoiceName = VoiceName & { userId: string; confidence: number };

export interface MeetingVoices {
  /** segmentKey → the recognised voice of that line. */
  lines: Map<string, LineVoiceName>;
  /** userId → name in this meeting's org (for labels). */
  users: Map<string, VoiceUser>;
  /** Person ids in the org with an enrolled voice (precedence: a label named for one isn't overruled). */
  enrolled: Set<string>;
  /** A video call (0097): who each side is, per session (lib/voice/channel.ts). Absent in the room. */
  call?: CallPeople;
}

export const NO_VOICES: MeetingVoices = { lines: new Map(), users: new Map(), enrolled: new Set() };

export interface VoiceSegment {
  el_session_id: string;
  segment_index: number;
  run_index: number;
  start_ms: number;
  end_ms?: number | null;
  wall_start_at?: string | null;
  /** A video call's side of the line (0097, segments.channel). */
  channel?: "mic" | "tab" | null;
}

const keyOf = (s: VoiceSegment) => `${s.el_session_id}:${s.segment_index}:${s.run_index}`;

export function nameLines(
  segments: VoiceSegment[],
  meetingStartMs: number,
  turns: VoiceTurn[],
  users: Map<string, VoiceUser>,
  enrolled: Set<string> = new Set(),
): MeetingVoices {
  if (!turns.length) return { lines: new Map(), users, enrolled };
  const voices = voicesForLines(
    segments.map((s) => ({ key: keyOf(s), ...lineTime(s, meetingStartMs) })),
    turns,
  );
  const lines = new Map<string, LineVoiceName>();
  for (const [key, v] of voices) {
    const u = users.get(v.userId);
    if (!u) continue; // a voice deleted meanwhile, or no name to give
    lines.set(key, { name: u.name, personId: u.personId, level: v.level, userId: v.userId, confidence: v.confidence });
  }
  return { lines, users, enrolled };
}

/**
 * One voice for each label's lines (`labelOf` gives a line's resolved label key, e.g.
 * `<session>::<label>`), when one voice holds most of that label's talk.
 */
export function labelVoices(
  segments: VoiceSegment[],
  voices: MeetingVoices,
  labelOf: (s: VoiceSegment) => string | null,
): Map<string, VoiceName & { userId: string }> {
  const per = new Map<string, { lines: (LineVoice & { lineMs: number })[]; total: number }>();
  for (const s of segments) {
    const label = labelOf(s);
    if (!label) continue;
    const ms = Math.max(1, Number(s.end_ms ?? s.start_ms) - Number(s.start_ms));
    const e = per.get(label) ?? { lines: [], total: 0 };
    e.total += ms;
    const v = voices.lines.get(keyOf(s));
    if (v) e.lines.push({ userId: v.userId, confidence: v.confidence, level: v.level as VoiceLevel, overlapMs: ms, lineMs: ms });
    per.set(label, e);
  }
  const out = new Map<string, VoiceName & { userId: string }>();
  for (const [label, e] of per) {
    if (!e.lines.length) continue;
    const d = dominantVoice(e.lines, e.total);
    const u = d && voices.users.get(d.userId);
    if (d && u) out.set(label, { name: u.name, personId: u.personId, level: d.level, userId: d.userId });
  }
  return out;
}
