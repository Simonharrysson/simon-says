import { describe, expect, it } from "vitest";
import sv from "@/lib/i18n/messages/sv/account.json";
import { ENROL_MAX_MS } from "./consent";
import {
  END_PAUSE_MS,
  HOLD_MAX_MS,
  initialPace,
  planSentence,
  SNAP_PAUSE_MS,
  stepPace,
  wordIndex,
  wordMs,
  type PaceState,
  type SentencePlan,
} from "./pace";

const FRAME = 16;
const VOICE = 0.12;
const QUIET = 0.002;

/**
 * Feed `ms` of frames. VOICE is speech-like: loud syllables with short dips between them (shorter
 * than the hangover), as a real voice has; any other level is fed as it is.
 */
function run(state: PaceState, plans: SentencePlan[], level: number, ms: number): PaceState {
  let s = state;
  for (let t = 0; t < ms; t += FRAME) {
    const dip = level === VOICE && t % 192 >= 160;
    s = stepPace(s, plans, { level: dip ? QUIET * 4 : level, dt: Math.min(FRAME, ms - t) });
  }
  return s;
}

const plans = ["Simon Says lyssnar på mötet och skriver ner det viktigaste.", "Beslut hamnar hos rätt person."].map(planSentence);

describe("voice pace (Konto → Din röst)", () => {
  it("plans a sentence: longer words take longer", () => {
    const p = planSentence("Ja, sjutton möten.");
    expect(p.words).toEqual(["Ja,", "sjutton", "möten."]);
    expect(wordMs("sjutton")).toBeGreaterThan(wordMs("Ja,"));
    expect(p.total).toBe(p.ends.at(-1));
  });

  it("a lone dash rides with the word before it", () => {
    expect(planSentence("det är jag – hör du?").words).toEqual(["det", "är", "jag –", "hör", "du?"]);
  });

  it("stays on the first word while it is quiet", () => {
    const s = run(initialPace(), plans, QUIET, 5000);
    expect(s.heard).toBe(false);
    expect(s.sentence).toBe(0);
    expect(wordIndex(s, plans)).toBe(0);
  });

  it("moves word by word while voice is heard, at the reading pace", () => {
    let s = run(initialPace(), plans, VOICE, plans[0].ends[0] + 20);
    expect(s.heard).toBe(true);
    expect(wordIndex(s, plans)).toBe(1);
    s = run(s, plans, VOICE, plans[0].ends[2] - plans[0].ends[0]);
    expect(wordIndex(s, plans)).toBe(3);
  });

  it("pauses when the reader pauses, and goes on when they go on", () => {
    let s = run(initialPace(), plans, VOICE, plans[0].ends[1] + 20);
    const at = wordIndex(s, plans);
    s = run(s, plans, QUIET, 3000);
    expect(wordIndex(s, plans)).toBe(at);
    expect(s.sentence).toBe(0);
    s = run(s, plans, VOICE, plans[0].ends[2] - plans[0].ends[1]);
    expect(wordIndex(s, plans)).toBe(at + 1);
  });

  it("rides over a short dip in the voice", () => {
    let s = run(initialPace(), plans, VOICE, 200);
    s = run(s, plans, QUIET, 120);
    expect(s.progress).toBeGreaterThanOrEqual(320 - FRAME);
  });

  it("never leaves the sentence while the voice goes on, and moves on after the reader's pause", () => {
    let s = run(initialPace(), plans, VOICE, plans[0].total + 1000);
    expect(s.sentence).toBe(0);
    expect(wordIndex(s, plans)).toBe(plans[0].words.length);
    s = run(s, plans, QUIET, END_PAUSE_MS + 50);
    expect(s.sentence).toBe(1);
    expect(wordIndex(s, plans)).toBe(0);
  });

  it("moves on at the end even if the room never goes quiet", () => {
    const s = run(initialPace(), plans, VOICE, plans[0].total + HOLD_MAX_MS + 50);
    expect(s.sentence).toBe(1);
  });

  it("catches up a faster reader: most of the sentence lit, then quiet", () => {
    let s = run(initialPace(), plans, VOICE, plans[0].total * 0.75);
    expect(wordIndex(s, plans)).toBeLessThan(plans[0].words.length);
    s = run(s, plans, QUIET, SNAP_PAUSE_MS + 400);
    expect(s.sentence).toBe(1);
  });

  it("does not skip ahead on a breath early in the sentence", () => {
    let s = run(initialPace(), plans, VOICE, plans[0].total * 0.3);
    s = run(s, plans, QUIET, 4000);
    expect(s.sentence).toBe(0);
    expect(s.flushing).toBe(false);
  });

  it("learns a steady hum as the room, not as voice", () => {
    let s = run(initialPace(), plans, 0.02, 4000);
    const before = s.progress;
    s = run(s, plans, 0.02, 2000);
    expect(s.progress).toBe(before);
    s = run(s, plans, VOICE, 500);
    expect(s.progress).toBeGreaterThan(before + 400);
  });

  it("never takes a loud, steady voice for the room", () => {
    let s = initialPace();
    for (let t = 0; t < 4000; t += FRAME) s = stepPace(s, plans, { level: 0.2, dt: FRAME });
    expect(s.progress).toBeGreaterThan(3500);
  });

  it("counts a long background frame as at most a quarter second", () => {
    const s = stepPace(initialPace(), plans, { level: VOICE, dt: 60_000 });
    expect(s.progress).toBe(250);
  });

  it("stays done after the last sentence", () => {
    let s = run(initialPace(), plans, VOICE, plans[0].total);
    s = run(s, plans, QUIET, 600);
    s = run(s, plans, VOICE, plans[1].total);
    s = run(s, plans, QUIET, 600);
    expect(s.sentence).toBe(2);
    expect(run(s, plans, VOICE, 2000)).toBe(s);
  });

  it("the four real sentences fit in the recording, read at the cursor's pace with a pause after each", () => {
    const voice = sv.voice;
    const real = [voice.s1, voice.s2, voice.s3, voice.s4].map(planSentence);
    let s = initialPace();
    let ms = 0;
    for (const p of real) {
      s = run(s, real, VOICE, p.total);
      s = run(s, real, QUIET, 600);
      ms += p.total + 600;
    }
    expect(s.sentence).toBe(4);
    expect(ms).toBeLessThan(ENROL_MAX_MS - 1000);
    // A natural pace: between 2.3 and 3 words a second.
    const words = real.reduce((a, p) => a + p.words.length, 0);
    const wps = words / (real.reduce((a, p) => a + p.total, 0) / 1000);
    expect(wps).toBeGreaterThan(2.3);
    expect(wps).toBeLessThan(3);
  });
});
