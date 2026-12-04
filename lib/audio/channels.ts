// A video call's two sides (0097): which one a transcript line came from. The call keeps the
// user's MIC and the call TAB as separate inputs (call-capture.ts); ElevenLabs still gets one
// mixed stream (one realtime session, no extra cost). So every 100 ms block also carries each
// side's loudness, and a line is given the side that holds its time span:
//
//   - a block is "mic" when the mic is at least DOMINANCE times as loud as the tab, "tab" the other
//     way round, "both" when neither dominates (crosstalk), and silent below VOICED_RMS on both;
//   - echo: the call bleeding into the mic (no headphones) is much quieter in the mic than in the
//     tab, so those blocks are "tab", never the user's;
//   - a line is a side only when at least SIDE_SHARE of its voiced blocks are that side and it has
//     MIN_VOICED_BLOCKS of them. Anything else (crosstalk, too short, no tab attached, no times)
//     is null: the line keeps the naming it had before (only certain claims).
//
// Loudness only (one RMS number per side and block): no sound is kept. Pure; browser and tests.

export type Channel = "mic" | "tab";

/** One block's loudness per side: RMS of the float samples. `tab` null: no tab was attached. */
export interface ChannelEnergy {
  mic: number;
  tab: number | null;
  /**
   * Which shared tab (or rebuilt audio graph) this block is from, counted by the capture: when it
   * changes, the tab has to be heard again before lines get a side (TAB_HEARD_BLOCKS).
   */
  share?: number;
}

/** RMS from which a side counts as sounding (≈ −40 dBFS; the meters' HEARD_LEVEL is 0.016). */
export const VOICED_RMS = 0.01;
/** A side dominates a block when its RMS is at least this many times the other's (≈ 8 dB). */
export const DOMINANCE = 2.5;
/** A line needs this many voiced blocks (300 ms) before it gets a side. */
export const MIN_VOICED_BLOCKS = 3;
/** Share of a line's voiced blocks one side must hold. */
export const SIDE_SHARE = 0.75;
/**
 * No side at all until the tab has been heard this long (blocks where the tab dominates): a
 * shared tab that stays silent (the wrong tab, or the call running in a desktop app whose sound
 * reaches the mic through the speakers) would make every voice the mic's.
 */
export const TAB_HEARD_BLOCKS = 20;
/**
 * The tab silent this long (30 s) re-arms that guard: Chrome's "Dela den här fliken i stället"
 * keeps the same tracks (nothing in the capture notices), and the new tab may be the wrong one.
 */
export const TAB_SILENT_RESET_BLOCKS = 300;

export type BlockSide = Channel | "both" | null;

/** One block's side (null: silent, or no tab attached). */
export function blockSide(e: ChannelEnergy): BlockSide {
  if (e.tab === null || !Number.isFinite(e.mic) || !Number.isFinite(e.tab)) return null;
  if (e.mic < VOICED_RMS && e.tab < VOICED_RMS) return null;
  if (e.mic >= DOMINANCE * e.tab) return "mic";
  if (e.tab >= DOMINANCE * e.mic) return "tab";
  return "both";
}

export interface Attribution {
  channel: Channel | null;
  /** Voiced blocks per side (for the log). */
  mic: number;
  tab: number;
  both: number;
}

/** The side of a line from its blocks (see the top of the file). */
export function attributeChannel(blocks: (ChannelEnergy | undefined)[]): Attribution {
  let mic = 0;
  let tab = 0;
  let both = 0;
  for (const b of blocks) {
    const side = b ? blockSide(b) : null;
    if (side === "mic") mic++;
    else if (side === "tab") tab++;
    else if (side === "both") both++;
  }
  const voiced = mic + tab + both;
  let channel: Channel | null = null;
  if (voiced >= MIN_VOICED_BLOCKS) {
    if (mic >= SIDE_SHARE * voiced) channel = "mic";
    else if (tab >= SIDE_SHARE * voiced) channel = "tab";
  }
  return { channel, mic, tab, both };
}

/** RMS of float samples (0 for an empty block). */
export function rms(block: Float32Array | null | undefined): number {
  if (!block || block.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
  return Math.sqrt(sum / block.length);
}

/**
 * The per-block loudness of one ElevenLabs socket, by the socket's audio time (the clock word
 * timestamps use): block i covers [i·blockMs, (i+1)·blockMs). Kept in memory for the socket's
 * life only (a few numbers a second); never posted or stored.
 */
export class EnergyTrack {
  private mic: number[] = [];
  private tab: (number | null)[] = [];

  constructor(readonly blockMs = 100) {}

  /** The block that starts at the socket's audio time `atMs`. */
  set(atMs: number, e: ChannelEnergy): void {
    const i = Math.round(atMs / this.blockMs);
    if (i < 0 || !Number.isSafeInteger(i)) return;
    this.mic[i] = e.mic;
    this.tab[i] = e.tab;
  }

  /** The blocks overlapping [startMs, endMs) (an unknown block is undefined). */
  between(startMs: number, endMs: number): (ChannelEnergy | undefined)[] {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
    const from = Math.max(0, Math.floor(startMs / this.blockMs));
    const to = Math.min(this.mic.length, Math.ceil(endMs / this.blockMs));
    const out: (ChannelEnergy | undefined)[] = [];
    for (let i = from; i < to; i++) out.push(this.mic[i] === undefined ? undefined : { mic: this.mic[i], tab: this.tab[i] ?? null });
    return out;
  }

  /** Blocks recorded so far. */
  get length(): number {
    return this.mic.length;
  }
}
