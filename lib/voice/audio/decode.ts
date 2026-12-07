import { OpusDecoder } from "opus-decoder";
import { SAMPLE_RATE } from "../score";
import { readWebmOpus, type OpusTrack } from "./webm";

// A meeting chunk (WebM/Opus) → mono float PCM at 16 kHz, in memory only. libopus (as WASM, the
// opus-decoder package) decodes straight to 16 kHz; channels are averaged (a call's two sides are
// already one mix, lib/audio/recorder.ts). Null when the file holds no Opus audio we can read; an
// error when libopus rejects more than a few of its packets (a broken file is not silence).

export async function decodeWebmOpus(bytes: Uint8Array): Promise<Float32Array | null> {
  const track = readWebmOpus(bytes);
  return track ? decodeOpusTrack(track) : null;
}

export async function decodeOpusTrack(track: OpusTrack): Promise<Float32Array | null> {
  if (!track.packets.length) return null;
  const decoder = new OpusDecoder({
    sampleRate: SAMPLE_RATE,
    channels: track.channels,
    preSkip: track.preSkip,
    ...(track.streamCount !== undefined ? { streamCount: track.streamCount, coupledStreamCount: track.coupledStreamCount, channelMappingTable: track.channelMappingTable } : {}),
  });
  try {
    await decoder.ready;
    const { channelData, samplesDecoded, errors } = decoder.decodeFrames(track.packets);
    if (errors.length > Math.max(2, track.packets.length * 0.05)) throw new Error(`opus: ${errors.length} of ${track.packets.length} packets undecodable`);
    if (errors.length) console.warn(`opus: ${errors.length} of ${track.packets.length} packets undecodable (skipped)`);
    if (!samplesDecoded || !channelData.length) return null;
    if (channelData.length === 1) return channelData[0].slice(0, samplesDecoded);
    const out = new Float32Array(samplesDecoded);
    for (const ch of channelData) for (let i = 0; i < samplesDecoded; i++) out[i] += ch[i] / channelData.length;
    return out;
  } finally {
    decoder.free();
  }
}
