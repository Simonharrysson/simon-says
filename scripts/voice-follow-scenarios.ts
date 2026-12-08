/**
 * Readers for scripts/measure-voice-follow.ts: the enrolment's sentences read aloud by macOS `say`
 * (-v Alva), piece by piece, with the pauses a person makes (between sentences, at a comma, or a
 * long hesitation just before a sentence's last word) put in as exact silence. Each piece is timed
 * from its own samples, so the reader's every pause and every sentence end is known to the
 * millisecond without a transcript of our own (no batch speech-to-text, no cost).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitWords } from "../lib/voice/follow";

export const RATE = 16_000;
/** Silence before the reader starts: the page's mic is open, and its onset detector has a clean edge. */
const LEAD_MS = 1500;

export interface Scenario {
  name: string;
  /** `say -r`: words a minute. */
  rate: number;
  /** Silence between two sentences. */
  gapMs: number;
  /** The English sentences (3 and 4) in this voice instead of Alva's Swedish one. */
  english?: string;
  /** Per sentence: pauses after word k (0-based, words on screen), in ms. */
  pauses?: Record<number, [afterWord: number, ms: number][]>;
}

export const SCENARIOS: Scenario[] = [
  // Reading straight on, at a normal and a quick pace.
  { name: "flow180", rate: 180, gapMs: 400 },
  { name: "fast220", rate: 220, gapMs: 250 },
  // The same, with the English sentences in an English voice (Alva reads them with Swedish sounds).
  { name: "flow180en", rate: 180, gapMs: 400, english: "Daniel" },
  { name: "fast220en", rate: 220, gapMs: 250, english: "Daniel" },
  // Slow, with a breath at each comma (and one in the first sentence).
  {
    name: "slow140",
    rate: 140,
    gapMs: 900,
    pauses: { 0: [[4, 900]], 1: [[4, 900]], 2: [[9, 900]], 3: [[3, 900]] },
  },
  // Hesitating: a long pause just before each sentence's last word or two (most of it read).
  {
    name: "hesitate",
    rate: 200,
    gapMs: 400,
    pauses: { 0: [[7, 1400]], 1: [[9, 1400]], 2: [[10, 1400]], 3: [[9, 1400]] },
  },
  { name: "hesitateEn", rate: 200, gapMs: 400, english: "Daniel", pauses: { 0: [[7, 1400]], 1: [[9, 1400]], 2: [[10, 1400]], 3: [[9, 1400]] } },
];

export interface Piece {
  /** Words on screen it covers: [first, last]. */
  first: number;
  last: number;
  /** Voiced from, to: ms from the reader's first sound. */
  start: number;
  end: number;
}
export interface Timeline {
  sentences: { start: number; end: number; pieces: Piece[] }[];
  /** Total length, ms from the first sound. */
  lengthMs: number;
}

function readWav(file: string): Int16Array {
  const b = readFileSync(file);
  let p = 12;
  while (p < b.length) {
    const id = b.toString("ascii", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === "data") return new Int16Array(b.buffer.slice(b.byteOffset + p + 8, b.byteOffset + p + 8 + size));
    p += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}

function writeWav(file: string, samples: Int16Array) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + samples.length * 2, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(samples.length * 2, 40);
  writeFileSync(file, Buffer.concat([h, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]));
}

/** The voiced part of a piece: from the first to the last 10 ms frame above the bar. */
function trim(s: Int16Array): Int16Array {
  const frame = RATE / 100;
  const loud = (i: number) => {
    let sum = 0;
    for (let k = i; k < Math.min(s.length, i + frame); k++) sum += (s[k] / 32768) ** 2;
    return Math.sqrt(sum / frame) > 0.01;
  };
  let a = 0;
  while (a < s.length && !loud(a)) a += frame;
  let z = s.length - frame;
  while (z > a && !loud(z)) z -= frame;
  return s.slice(a, Math.min(s.length, z + frame));
}

/** The reader as a 16 kHz WAV (for Chrome's fake mic) and the timeline of what was said when. */
export function buildReader(sc: Scenario, sentences: string[], outWav: string): Timeline {
  const dir = mkdtempSync(join(tmpdir(), "voice-follow-"));
  const parts: Int16Array[] = [new Int16Array((RATE * LEAD_MS) / 1000)];
  let at = 0; // ms from the first sound
  const ms = (n: number) => (n / RATE) * 1000;
  const silence = (m: number) => {
    parts.push(new Int16Array(Math.round((RATE * m) / 1000)));
    at += m;
  };
  const timeline: Timeline = { sentences: [], lengthMs: 0 };
  sentences.forEach((text, si) => {
    const words = splitWords(text);
    const cuts = [...(sc.pauses?.[si] ?? [])].sort((a, b) => a[0] - b[0]);
    const bounds: [number, number, number][] = [];
    let from = 0;
    for (const [after, pause] of cuts) {
      bounds.push([from, after, pause]);
      from = after + 1;
    }
    bounds.push([from, words.length - 1, 0]);
    const pieces: Piece[] = [];
    for (const [first, last, pause] of bounds) {
      const file = join(dir, `s${si}-${first}.wav`);
      execFileSync("say", ["-v", si >= 2 && sc.english ? sc.english : "Alva", "-r", String(sc.rate), "-o", file, "--data-format=LEI16@16000", words.slice(first, last + 1).join(" ")]);
      const voiced = trim(readWav(file));
      pieces.push({ first, last, start: at, end: at + ms(voiced.length) });
      parts.push(voiced);
      at += ms(voiced.length);
      if (pause) silence(pause);
    }
    timeline.sentences.push({ start: pieces[0].start, end: pieces[pieces.length - 1].end, pieces });
    if (si < sentences.length - 1) silence(sc.gapMs);
  });
  silence(3000);
  timeline.lengthMs = at;
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  writeWav(outWav, all);
  return timeline;
}
