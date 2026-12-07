import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { speechSeconds } from "../score";
import { decodeOpusTrack, decodeWebmOpus } from "./decode";
import { readWebmOpus } from "./webm";

// Two chunks recorded by Chrome's own MediaRecorder (audio/webm;codecs=opus, 24 kbit/s, ~15 s each,
// rotated like lib/audio/recorder.ts) from a fake microphone playing synthetic voices (macOS `say`).
const chunk = (n: number) => new Uint8Array(readFileSync(new URL(`../../../fixtures/voice/chrome-chunk-${n}.webm`, import.meta.url)));

describe("WebM/Opus chunks", () => {
  it("reads the Opus track of a MediaRecorder file: header and packets", () => {
    const t = readWebmOpus(chunk(0))!;
    expect(t).not.toBeNull();
    expect([1, 2]).toContain(t.channels);
    expect(t.preSkip).toBeGreaterThanOrEqual(0);
    // ~15 s of Opus frames (Chrome packs 20–60 ms in each).
    expect(t.packets.length).toBeGreaterThan(240);
    expect(t.packets.length).toBeLessThan(760);
  });

  it("decodes to 16 kHz mono float PCM of the recorded length, with speech in it", async () => {
    for (const n of [0, 1]) {
      const pcm = (await decodeWebmOpus(chunk(n)))!;
      expect(pcm.length / 16_000).toBeGreaterThan(14.5);
      expect(pcm.length / 16_000).toBeLessThan(15.5);
      expect(pcm.every((x) => Number.isFinite(x) && Math.abs(x) <= 1.5)).toBe(true);
      expect(speechSeconds(pcm)).toBeGreaterThan(5);
    }
  });

  it("refuses what is not WebM/Opus, and survives a file cut short", async () => {
    expect(readWebmOpus(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(await decodeWebmOpus(new TextEncoder().encode("not a webm file at all"))).toBeNull();
    const whole = chunk(0);
    const cut = (await decodeWebmOpus(whole.subarray(0, Math.floor(whole.length / 2))))!;
    expect(cut.length / 16_000).toBeGreaterThan(5);
    expect(cut.length / 16_000).toBeLessThan(10);
  });

  it("reads a live recording's unknown-size Segment and Clusters", async () => {
    // Rewrite the Segment's and every Cluster's size as "unknown" (all ones), as a browser does
    // while it streams: the same packets come out.
    const b = new Uint8Array(chunk(1));
    let changed = 0;
    for (let i = 0; i + 4 < b.length; i++) {
      const seg = b[i] === 0x18 && b[i + 1] === 0x53 && b[i + 2] === 0x80 && b[i + 3] === 0x67;
      const clu = b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75;
      if (!seg && !clu) continue;
      const first = b[i + 4];
      let len = 1;
      while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
      b[i + 4] = (0xff >> (len - 1)) | (0x80 >> (len - 1));
      for (let k = 1; k < len; k++) b[i + 4 + k] = 0xff;
      changed++;
    }
    expect(changed).toBeGreaterThan(1);
    expect(readWebmOpus(b)!.packets.length).toBe(readWebmOpus(chunk(1))!.packets.length);
  });

  it("refuses more than two channels (MediaRecorder records mono or stereo)", () => {
    const b = chunk(0).slice();
    const at = Buffer.from(b).indexOf("OpusHead");
    expect(at).toBeGreaterThan(0);
    b[at + 9] = 6;
    expect(readWebmOpus(b)).toBeNull();
  });

  it("a broken file is an error, not silence", async () => {
    const t = readWebmOpus(chunk(0))!;
    const junk = { ...t, packets: t.packets.map((p) => p.map(() => 0xff)) };
    await expect(decodeOpusTrack(junk)).rejects.toThrow(/undecodable/);
  });
});
