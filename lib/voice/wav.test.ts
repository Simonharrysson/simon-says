import { describe, expect, it } from "vitest";
import { encodeWav, parseWav } from "./wav";

describe("WAV, 16 kHz mono 16-bit", () => {
  it("round-trips what the browser sends", () => {
    const pcm = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 10) * 0.5);
    const back = parseWav(encodeWav(pcm))!;
    expect(back).toHaveLength(1600);
    for (let i = 0; i < pcm.length; i += 97) expect(back[i]).toBeCloseTo(pcm[i], 3);
  });
  it("refuses any other format, and a data size that lies is cut to the bytes", () => {
    const w = encodeWav(new Float32Array(100));
    const stereo = w.slice();
    new DataView(stereo.buffer).setUint16(22, 2, true);
    expect(parseWav(stereo)).toBeNull();
    const rate = w.slice();
    new DataView(rate.buffer).setUint32(24, 44_100, true);
    expect(parseWav(rate)).toBeNull();
    expect(parseWav(new TextEncoder().encode("RIFF....WEBM not a wav at all, no no no no no"))).toBeNull();
    const lying = w.slice();
    new DataView(lying.buffer).setUint32(40, 1e9, true);
    expect(parseWav(lying)).toHaveLength(100);
  });
});
