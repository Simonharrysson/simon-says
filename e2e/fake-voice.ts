import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A stand-in voice for Chrome's fake microphone (--use-file-for-fake-audio-capture), for the specs
// that read aloud (Konto → Din röst): Chrome's own fake device only beeps (20 ms every half second),
// which is not much voice. This is 4 s of a voiced, vowel-like sound in syllables (short dips, as
// speech has) and then 1 s of quiet, looped by Chrome: a reader who pauses after each sentence.
// Synthetic, no one's voice. Written once per worker to the temp folder.

const RATE = 16_000;

export function fakeVoiceWav(): string {
  const seconds = 5;
  const n = RATE * seconds;
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    if (t >= 4) continue; // the pause
    const syllable = t % 0.25; // four syllables a second, a short dip between them
    const env = syllable < 0.03 ? syllable / 0.03 : syllable > 0.22 ? (0.25 - syllable) / 0.03 : 1;
    const f0 = 140 + 15 * Math.sin(2 * Math.PI * 0.7 * t); // a little melody
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * f0 * h * t) / h;
    pcm[i] = Math.round(0.25 * env * v * 32767 * 0.6);
  }
  const data = Buffer.from(pcm.buffer);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVE", 8);
  head.write("fmt ", 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  const file = join(tmpdir(), "simon-says-e2e-voice.wav");
  writeFileSync(file, Buffer.concat([head, data]));
  return file;
}
