/** One diarized run. Times are session-relative ms (from the start of the ElevenLabs session). */
export interface Run {
  segmentIndex: number;
  runIndex: number;
  speaker: string;
  text: string;
  startMs: number;
  endMs: number;
}

/** A run as posted to the ingest. Key: (elSessionId, segmentIndex, runIndex). */
export type SegmentIn = Run & {
  elSessionId: string;
  lang?: string;
  /** Röster (0081): when the run started by the browser's clock (epoch ms), to match voices. */
  wallStartMs?: number;
  /**
   * A video call (0097): the side the run came from, by each side's loudness over its time span
   * (lib/audio/channels.ts): "mic" = the person recording, "tab" = the others in the call. Absent
   * in the room, and when no side is clear (crosstalk, too short).
   */
  channel?: "mic" | "tab";
};

/** `from` speaker labels of one ElevenLabs session now mean `into`. */
export interface MergeIn {
  elSessionId: string;
  from: string[];
  into: string;
}
