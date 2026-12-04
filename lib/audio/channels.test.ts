import { describe, expect, it } from "vitest";
import { attributeChannel, blockSide, EnergyTrack, MIN_VOICED_BLOCKS, rms, type ChannelEnergy } from "./channels";

// Loudness per block (RMS): a voice ≈ 0.05–0.2, the room's hum ≈ 0.002, echo after the browser's
// echo cancellation ≈ a tenth of the call.
const SPEECH = 0.08;
const QUIET = 0.002;
const blocks = (n: number, e: ChannelEnergy) => Array.from({ length: n }, () => ({ ...e }));

describe("blockSide", () => {
  it("mic, tab, crosstalk, silence, and no tab at all", () => {
    expect(blockSide({ mic: SPEECH, tab: QUIET })).toBe("mic");
    expect(blockSide({ mic: QUIET, tab: SPEECH })).toBe("tab");
    expect(blockSide({ mic: SPEECH, tab: SPEECH * 0.8 })).toBe("both");
    expect(blockSide({ mic: QUIET, tab: QUIET })).toBeNull();
    // No tab attached: never counts as the mic's (the stream pauses then anyway).
    expect(blockSide({ mic: SPEECH, tab: null })).toBeNull();
    expect(blockSide({ mic: Number.NaN, tab: SPEECH })).toBeNull();
  });

  it("echo: the call bleeding into the mic is the tab's", () => {
    expect(blockSide({ mic: SPEECH / 10, tab: SPEECH })).toBe("tab");
    // Even a loud bleed (no echo cancellation) stays the tab's while the tab dominates.
    expect(blockSide({ mic: SPEECH / 3, tab: SPEECH })).toBe("tab");
  });
});

describe("attributeChannel", () => {
  it("the starter talking alone: mic", () => {
    expect(attributeChannel(blocks(20, { mic: SPEECH, tab: QUIET })).channel).toBe("mic");
  });

  it("someone in the call talking: tab, also with their voice bleeding into the mic", () => {
    expect(attributeChannel(blocks(20, { mic: QUIET, tab: SPEECH })).channel).toBe("tab");
    expect(attributeChannel(blocks(20, { mic: SPEECH / 6, tab: SPEECH })).channel).toBe("tab");
  });

  it("crosstalk: both loud most of the time → no side (existing behaviour)", () => {
    const a = attributeChannel([...blocks(12, { mic: SPEECH, tab: SPEECH }), ...blocks(4, { mic: SPEECH, tab: QUIET })]);
    expect(a).toEqual({ channel: null, mic: 4, tab: 0, both: 12 });
  });

  it("two people taking turns inside one line: neither side holds 75 % → no side", () => {
    expect(attributeChannel([...blocks(10, { mic: SPEECH, tab: QUIET }), ...blocks(10, { mic: QUIET, tab: SPEECH })]).channel).toBeNull();
  });

  it("a short interjection from the other side doesn't flip a line", () => {
    expect(attributeChannel([...blocks(18, { mic: SPEECH, tab: QUIET }), ...blocks(3, { mic: QUIET, tab: SPEECH })]).channel).toBe("mic");
  });

  it("silence between words doesn't count; too few voiced blocks → no side", () => {
    expect(attributeChannel([...blocks(30, { mic: QUIET, tab: QUIET }), ...blocks(MIN_VOICED_BLOCKS, { mic: SPEECH, tab: QUIET })]).channel).toBe("mic");
    expect(attributeChannel(blocks(MIN_VOICED_BLOCKS - 1, { mic: SPEECH, tab: QUIET })).channel).toBeNull();
    expect(attributeChannel([]).channel).toBeNull();
  });

  it("unknown blocks (a gap in the track) count as nothing", () => {
    expect(attributeChannel([undefined, ...blocks(5, { mic: QUIET, tab: SPEECH }), undefined]).channel).toBe("tab");
  });
});

describe("EnergyTrack", () => {
  it("indexes blocks by the socket's audio time and returns those overlapping a span", () => {
    const t = new EnergyTrack(100);
    for (let i = 0; i < 10; i++) t.set(i * 100, { mic: i, tab: 0 });
    expect(t.length).toBe(10);
    expect(t.between(250, 520).map((b) => b?.mic)).toEqual([2, 3, 4, 5]);
    expect(t.between(900, 5000).map((b) => b?.mic)).toEqual([9]);
    // No times (a run without word timestamps) or a reversed span: nothing.
    expect(t.between(0, 0)).toEqual([]);
    expect(t.between(500, 200)).toEqual([]);
  });

  it("gaps stay unknown", () => {
    const t = new EnergyTrack(100);
    t.set(0, { mic: 1, tab: null });
    t.set(300, { mic: 2, tab: 0.5 });
    expect(t.between(0, 400)).toEqual([{ mic: 1, tab: null }, undefined, undefined, { mic: 2, tab: 0.5 }]);
  });

  it("rms of float samples", () => {
    expect(rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(rms(new Float32Array(0))).toBe(0);
    expect(rms(null)).toBe(0);
  });
});
