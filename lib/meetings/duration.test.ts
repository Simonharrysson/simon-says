import { describe, expect, it } from "vitest";
import { meetingSeconds } from "./seconds";

const start = "2026-11-28T18:00:00.000Z";
const at = (sec: number) => new Date(Date.parse(start) + sec * 1000).toISOString();

describe("meetingSeconds", () => {
  it("a real meeting: the wall-clock span (its transcript fits inside it)", () => {
    expect(meetingSeconds(start, at(84 * 60), (80 * 60 + 12) * 1000)).toBe(84 * 60);
    expect(meetingSeconds(start, at(30 * 60), null)).toBe(30 * 60);
  });

  it("a Testmöte played back at 4×: the transcript's length, never 2 min next to ▶ 08:23", () => {
    // 2.5 min of wall clock, the last line ends at 08:23.
    expect(meetingSeconds(start, at(150), (8 * 60 + 23) * 1000)).toBe(8 * 60 + 23);
  });

  it("no end yet: null; a clock that went backwards: 0", () => {
    expect(meetingSeconds(start, null, 5000)).toBeNull();
    expect(meetingSeconds(start, at(-10), null)).toBe(0);
  });
});
