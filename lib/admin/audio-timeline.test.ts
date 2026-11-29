import { describe, expect, it } from "vitest";
import { byteRange, chunkAt, lineAt } from "./audio-timeline";

const t = (s: number) => new Date(Date.UTC(2026, 10, 29, 18, 0, s)).toISOString();
const ms = (s: number) => Date.parse(t(s));

describe("admin audio timeline", () => {
  const chunks = [
    { startedAt: t(0), durationMs: 30_000 },
    { startedAt: t(30), durationMs: 10_000 },
    // A pause from 40 s to 50 s: no part holds it.
    { startedAt: t(50), durationMs: 30_000 },
  ];

  it("finds the part that holds a moment, none in a pause", () => {
    expect(chunkAt(chunks, ms(0))).toBe(0);
    expect(chunkAt(chunks, ms(29))).toBe(0);
    expect(chunkAt(chunks, ms(30))).toBe(1);
    expect(chunkAt(chunks, ms(45))).toBe(-1);
    expect(chunkAt(chunks, ms(79))).toBe(2);
    expect(chunkAt(chunks, ms(80))).toBe(-1);
    expect(chunkAt([], ms(1))).toBe(-1);
  });

  it("marks the line being heard", () => {
    const lines = [{ at: t(2) }, { at: t(10) }, { at: t(31) }];
    expect(lineAt(lines, ms(1))).toBe(-1);
    expect(lineAt(lines, ms(2))).toBe(0);
    expect(lineAt(lines, ms(20))).toBe(1);
    expect(lineAt(lines, ms(100))).toBe(2);
    expect(lineAt([], ms(5))).toBe(-1);
  });
});

describe("byteRange", () => {
  it("reads the Range header the player sends", () => {
    expect(byteRange(null, 100)).toBeNull();
    expect(byteRange("bytes=0-", 100)).toEqual([0, 99]);
    expect(byteRange("bytes=10-19", 100)).toEqual([10, 19]);
    expect(byteRange("bytes=90-500", 100)).toEqual([90, 99]);
    expect(byteRange("bytes=-10", 100)).toEqual([90, 99]);
    expect(byteRange("bytes=100-", 100)).toBe("invalid");
    expect(byteRange("bytes=5-1", 100)).toBe("invalid");
    expect(byteRange("bytes=0-1,4-5", 100)).toBe("invalid");
    expect(byteRange("items=0-1", 100)).toBe("invalid");
  });
});
