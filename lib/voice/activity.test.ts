import { describe, expect, it } from "vitest";
import sv from "@/lib/i18n/messages/sv/account.json";
import { ENROL_MAX_MS, ENROL_MIN_MS, ENROL_MIN_VOICED_MS, MIN_TEST_SPEECH_S, TEST_MAX_MS, TEST_MIN_MS, TEST_MIN_VOICED_MS } from "./consent";
import { canFinish, initialActivity, pointToFinish, POINT_TO_FINISH_MS, readingMs, shouldStop, stepActivity, type Activity } from "./activity";

const FRAME = 16;
const VOICE = 0.12;
const QUIET = 0.002;

/**
 * Feed `ms` of frames. VOICE is speech-like: loud syllables with short dips between them (shorter
 * than the hangover), as a real voice has; any other level is fed as it is.
 */
function run(state: Activity, level: number, ms: number): Activity {
  let s = state;
  for (let t = 0; t < ms; t += FRAME) {
    const dip = level === VOICE && t % 192 >= 160;
    s = stepActivity(s, { level: dip ? QUIET * 4 : level, dt: Math.min(FRAME, ms - t) });
  }
  return s;
}

describe("voice activity (Konto → Din röst)", () => {
  it("counts voice, riding over the short dips between syllables", () => {
    const s = run(initialActivity(), VOICE, 2000);
    expect(s.voicedMs).toBeGreaterThan(1950);
    expect(s.sinceVoice).toBeLessThan(200);
  });

  it("counts a pause from the last voice", () => {
    let s = run(initialActivity(), VOICE, 1000);
    s = run(s, QUIET, 800);
    expect(s.sinceVoice).toBeGreaterThanOrEqual(700);
    expect(s.voicedMs).toBeLessThan(1300);
  });

  it("silence is never voice", () => {
    expect(run(initialActivity(), QUIET, 5000).voicedMs).toBe(0);
  });

  it("learns a steady hum as the room, not as voice", () => {
    let s = run(initialActivity(), 0.02, 4000);
    const before = s.voicedMs;
    s = run(s, 0.02, 2000);
    expect(s.voicedMs).toBe(before);
    s = run(s, VOICE, 500);
    expect(s.voicedMs).toBeGreaterThan(before + 400);
  });

  it("never takes a loud, steady voice for the room", () => {
    let s = initialActivity();
    for (let t = 0; t < 4000; t += FRAME) s = stepActivity(s, { level: 0.2, dt: FRAME });
    expect(s.voicedMs).toBeGreaterThan(3500);
  });

  it("counts a long background frame as at most a quarter second", () => {
    expect(stepActivity(initialActivity(), { level: VOICE, dt: 60_000 }).voicedMs).toBe(250);
  });

  it("the sentences fit in the time, and reading them gives enough voice to learn from", () => {
    const v = sv.voice;
    const enrol = [v.s1, v.s2, v.s3, v.s4].map(readingMs);
    const test = [v.test1, v.test2, v.test3].map(readingMs);
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    // Read at a natural pace with a pause after each: inside the time, and well over the minimum.
    expect(sum(enrol) + 4 * 600).toBeLessThan(ENROL_MAX_MS - 1000);
    expect(sum(enrol) * 0.8).toBeGreaterThan(ENROL_MIN_VOICED_MS);
    expect(sum(test) + 3 * 600).toBeLessThan(TEST_MAX_MS - 1000);
    expect(sum(test) * 0.8).toBeGreaterThan(TEST_MIN_VOICED_MS);
  });

  it("Klar and the stop by itself wait for enough voice: never a finished recording that is then refused", () => {
    const enrol = { minMs: ENROL_MIN_MS, minVoicedMs: ENROL_MIN_VOICED_MS };
    // Past the time, not enough voice yet (the gap Klar used to leave open).
    expect(canFinish({ ...enrol, elapsedMs: 9000, voicedMs: 8000 })).toBe(false);
    expect(canFinish({ ...enrol, elapsedMs: 12_000, voicedMs: ENROL_MIN_VOICED_MS })).toBe(true);
    // The voice could not be measured (no Web Audio): the time alone.
    expect(canFinish({ ...enrol, elapsedMs: ENROL_MIN_MS, voicedMs: null })).toBe(true);
    // All read, but too little voice: keep listening, up to the end of the time.
    const stop = { ...enrol, maxMs: ENROL_MAX_MS };
    expect(shouldStop({ ...stop, elapsedMs: 15_000, voicedMs: 8000, allReadForMs: 2000 })).toBe(false);
    expect(shouldStop({ ...stop, elapsedMs: 15_000, voicedMs: 11_000, allReadForMs: 2000 })).toBe(true);
    expect(shouldStop({ ...stop, elapsedMs: 15_000, voicedMs: 11_000, allReadForMs: 300 })).toBe(false);
    expect(shouldStop({ ...stop, elapsedMs: 15_000, voicedMs: 11_000, allReadForMs: null })).toBe(false);
    expect(shouldStop({ ...stop, elapsedMs: ENROL_MAX_MS, voicedMs: 0, allReadForMs: null })).toBe(true);
  });

  it("the test asks the browser for less voice than the server needs: a brisk reader is not turned away, the server judges", () => {
    expect(TEST_MIN_VOICED_MS).toBeLessThan(MIN_TEST_SPEECH_S * 1000);
    expect(TEST_MIN_MS).toBeLessThanOrEqual(TEST_MIN_VOICED_MS);
  });
});

describe("pointToFinish: the last sentence read but its last word not heard", () => {
  it("quiet on the last sentence, and it can finish: point to Klar (a hint, never a move on)", () => {
    expect(pointToFinish({ onLast: true, finishable: true, sinceVoiceMs: POINT_TO_FINISH_MS })).toBe(true);
  });
  it("still reading, on an earlier sentence, or not yet enough to finish: nothing", () => {
    expect(pointToFinish({ onLast: true, finishable: true, sinceVoiceMs: POINT_TO_FINISH_MS - 1 })).toBe(false);
    expect(pointToFinish({ onLast: false, finishable: true, sinceVoiceMs: 10_000 })).toBe(false);
    expect(pointToFinish({ onLast: true, finishable: false, sinceVoiceMs: 10_000 })).toBe(false);
  });
});

