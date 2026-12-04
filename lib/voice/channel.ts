// A video call's sides as names (0097): which person a line's side stands for, and which side a
// whole label (an ElevenLabs speaker) is on. Pure: lib/names/channels.ts loads the people, tick.ts
// and speakers.ts apply them through pickName (lib/voice/precedence.ts).

import type { Channel } from "@/lib/audio/channels";
import type { ChannelName, ChannelWho } from "./precedence";

export type { Channel };

/** Who each side of a call meeting is, per ElevenLabs session. */
export interface CallPeople {
  /** Session → the person recording it (the mic side). Absent: not known (no name, no rule). */
  mic: Map<string, ChannelWho>;
  /** Session → the tab side's one other guest (a suggestion), when the calendar has exactly one person. */
  tab: Map<string, ChannelWho>;
}

/** The side of a line (or label) in a session as a ChannelName; null without a side or a call. */
export function channelName(call: CallPeople | null | undefined, sessionId: string, channel: Channel | null | undefined): ChannelName | null {
  if (!call || (channel !== "mic" && channel !== "tab")) return null;
  const mic = call.mic.get(sessionId) ?? null;
  const tab = call.tab.get(sessionId) ?? null;
  return channel === "mic" ? { channel, who: mic, certain: true, not: null } : { channel, who: tab, certain: false, not: mic };
}

/** A label is on a side when that side holds at least this share of its lines with a side… */
export const LABEL_SIDE_SHARE = 0.85;
/** …and lines with a side are at least this share of all its talk. */
export const LABEL_SIDE_MIN = 0.5;

export interface ChannelSegment {
  start_ms: number;
  end_ms?: number | null;
  channel?: Channel | null;
}

/**
 * Each label's side (`labelOf` gives a line's resolved label key, as for labelVoices): the side
 * that clearly holds its talk. A label two sides share (ElevenLabs mixed two people) gets none;
 * its lines still carry their own side.
 */
export function labelChannels<S extends ChannelSegment>(segments: S[], labelOf: (s: S) => string | null): Map<string, Channel> {
  const per = new Map<string, { total: number; mic: number; tab: number }>();
  for (const s of segments) {
    const label = labelOf(s);
    if (!label) continue;
    const ms = Math.max(1, Number(s.end_ms ?? s.start_ms) - Number(s.start_ms));
    const e = per.get(label) ?? { total: 0, mic: 0, tab: 0 };
    e.total += ms;
    if (s.channel === "mic") e.mic += ms;
    else if (s.channel === "tab") e.tab += ms;
    per.set(label, e);
  }
  const out = new Map<string, Channel>();
  for (const [label, e] of per) {
    const sided = e.mic + e.tab;
    if (!sided || sided < LABEL_SIDE_MIN * e.total) continue;
    if (e.mic >= LABEL_SIDE_SHARE * sided) out.set(label, "mic");
    else if (e.tab >= LABEL_SIDE_SHARE * sided) out.set(label, "tab");
  }
  return out;
}
