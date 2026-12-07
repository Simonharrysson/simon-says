// A meeting chunk is a WebM file with one Opus track (MediaRecorder, lib/audio/recorder.ts). This
// reads just enough of it to decode: the Opus header and the packets, in order. Pure (webm.test.ts).
//
// The file is read as a flat stream of EBML elements: the containers we care about (Segment,
// Cluster, Tracks, TrackEntry, Audio, BlockGroup) are stepped into, everything else is skipped by
// its size. So a live recording's "unknown size" Segment and Clusters need no special case.

export interface OpusTrack {
  channels: number;
  /** Samples at 48 kHz to drop at the start (OpusHead). */
  preSkip: number;
  /** Channel mapping family 1+: the stream layout (OpusHead); absent for mono/stereo. */
  streamCount?: number;
  coupledStreamCount?: number;
  channelMappingTable?: number[];
  packets: Uint8Array[];
}

const ID = {
  Segment: 0x18538067,
  Cluster: 0x1f43b675,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  Audio: 0xe1,
  Channels: 0x9f,
  BlockGroup: 0xa0,
  Block: 0xa1,
  SimpleBlock: 0xa3,
  EBML: 0x1a45dfa3,
} as const;
const CONTAINERS = new Set<number>([ID.Segment, ID.Cluster, ID.Tracks, ID.TrackEntry, ID.Audio, ID.BlockGroup]);
/** At most this many packets (20 ms each: over five minutes; a chunk is 30 s). */
const MAX_PACKETS = 20_000;

/** A variable-length integer at `at`: its value (marker bit kept for ids) and length; null if broken. */
function vint(b: Uint8Array, at: number, keepMarker: boolean): { value: number; len: number; unknown: boolean } | null {
  if (at >= b.length) return null;
  const first = b[at];
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || at + len > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  let allOnes = (first & (0xff >> len)) === 0xff >> len;
  for (let i = 1; i < len; i++) {
    value = value * 256 + b[at + i];
    if (b[at + i] !== 0xff) allOnes = false;
  }
  return { value, len, unknown: !keepMarker && allOnes };
}

/** The Opus track of a WebM file, or null when there is none or the file is not WebM. */
export function readWebmOpus(b: Uint8Array): OpusTrack | null {
  const head = vint(b, 0, true);
  if (!head || head.value !== ID.EBML) return null;
  const tracks: { number?: number; codec?: string; priv?: Uint8Array; channels?: number }[] = [];
  const blocks: { track: number; data: Uint8Array }[] = [];
  let at = 0;
  while (at < b.length) {
    const id = vint(b, at, true);
    if (!id) break;
    const size = vint(b, at + id.len, false);
    if (!size) break;
    const body = at + id.len + size.len;
    if (CONTAINERS.has(id.value)) {
      if (id.value === ID.TrackEntry) tracks.push({});
      at = body;
      continue;
    }
    if (size.unknown) break; // only containers may have an unknown size
    const end = body + size.value;
    if (end > b.length) break; // a cut-off last element: keep what came before
    const data = b.subarray(body, end);
    const track = tracks[tracks.length - 1];
    if (id.value === ID.TrackNumber && track) track.number = uint(data);
    else if (id.value === ID.CodecID && track) track.codec = ascii(data, 32);
    else if (id.value === ID.CodecPrivate && track) track.priv = data;
    else if (id.value === ID.Channels && track) track.channels = uint(data);
    else if (id.value === ID.SimpleBlock || id.value === ID.Block) {
      const n = vint(data, 0, false);
      // Track number, a 16-bit timecode, flags; no lacing (MediaRecorder never laces audio).
      if (n && data.length > n.len + 3 && !(data[n.len + 2] & 0x06)) {
        blocks.push({ track: n.value, data: data.subarray(n.len + 3) });
        if (blocks.length > MAX_PACKETS) return null;
      }
    }
    at = end;
  }
  const opus = tracks.find((t) => t.codec === "A_OPUS" && t.number !== undefined);
  if (!opus) return null;
  const header = opusHead(opus.priv);
  if (opus.priv && !header) return null; // a header we can't read (or not mono/stereo)
  const channels = header?.channels ?? opus.channels ?? 1;
  // MediaRecorder records mono (or stereo): anything else is not one of ours.
  if (channels < 1 || channels > 2) return null;
  return {
    channels,
    preSkip: header?.preSkip ?? 0,
    ...(header?.mapping ?? {}),
    packets: blocks.filter((x) => x.track === opus.number).map((x) => x.data),
  };
}

/** A short ASCII string (a codec id, a magic): at most `max` bytes read, never spread. */
function ascii(d: Uint8Array, max: number): string {
  let s = "";
  for (let i = 0; i < Math.min(d.length, max); i++) s += String.fromCharCode(d[i]);
  return d.length > max ? `${s}…` : s;
}

function uint(d: Uint8Array): number {
  let v = 0;
  for (const x of d.subarray(0, 6)) v = v * 256 + x;
  return v;
}

/** RFC 7845 §5.1 identification header (CodecPrivate of an Opus track). */
function opusHead(p: Uint8Array | undefined) {
  if (!p || p.length < 19 || ascii(p.subarray(0, 8), 8) !== "OpusHead") return null;
  const channels = p[9];
  if (channels < 1 || channels > 2) return null;
  const preSkip = p[10] | (p[11] << 8);
  const family = p[18];
  if (family === 0) return { channels, preSkip };
  if (p.length > 64) return null;
  if (p.length < 21 + channels) return null;
  return { channels, preSkip, mapping: { streamCount: p[19], coupledStreamCount: p[20], channelMappingTable: [...p.subarray(21, 21 + channels)] } };
}
