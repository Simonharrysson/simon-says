import { encodeWav, WAV_RATE } from "./wav";

// In the browser: a MediaRecorder recording (WebM/Opus, or MP4 in Safari) → the 16 kHz mono WAV
// that /api/voice/enrol and /api/voice/test take (lib/voice/wav.ts). The browser's own decoder and
// resampler; channels are mixed down by the mono destination.

export async function recordingToWav(blob: Blob): Promise<Blob> {
  const W = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctx = W.AudioContext ?? W.webkitAudioContext;
  if (!Ctx || typeof OfflineAudioContext === "undefined") throw new Error("no Web Audio");
  const ctx = new Ctx();
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
    const frames = Math.max(1, Math.ceil(audio.duration * WAV_RATE));
    const off = new OfflineAudioContext(1, frames, WAV_RATE);
    const src = off.createBufferSource();
    src.buffer = audio;
    src.connect(off.destination);
    src.start();
    const out = await off.startRendering();
    return new Blob([encodeWav(out.getChannelData(0)) as BlobPart], { type: "audio/wav" });
  } finally {
    void ctx.close().catch(() => {});
  }
}
