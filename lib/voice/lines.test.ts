import { describe, expect, it } from "vitest";
import { chooseShift, chunkShift, lineTime, placeTurns, priorShift, SEARCH_MS, shiftWindow, turnsFromOutput, WALL_SEARCH_MS, type IdentifyOutput, type VoiceTurn } from "./align";
import { labelVoices, nameLines, type VoiceSegment, type VoiceUser } from "./lines";
import { pickName, VOICE_OVER_HUMAN } from "./precedence";

// Regression (2026-12): a real meeting where the owner's enrolled voice matched at ~87 on every
// chunk, yet a third of his lines weren't named. Only he was enrolled, so the shift search (±10 s)
// slid his turns onto the others' lines on 19 of 57 chunks. Fictional people, ids and times; the
// shape is the real one: two ElevenLabs sessions with a pause between, 30 s chunks on the browser's clock,
// lines with browser times, one enrolled voice at 87.

const OWNER = "11111111-1111-4111-8111-111111111111";
const USERS = new Map<string, VoiceUser>([[OWNER, { name: "Ada Owner", personId: "pppppppp-pppp-4ppp-8ppp-pppppppppppp" }]]);
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const CHUNK_MS = 30_000;
const PAUSE_MS = 3 * 60_000;

type Seg = VoiceSegment & { speaker: string; who: "owner" | "b" | "c" };

/**
 * One session's talk, chunk by chunk: the owner says two short things, the others talk longer.
 * pyannote's turns run a little past the owner's words (it keeps his breath and trailing silence).
 */
function session(id: string, wallStart: number, chunks: number, ownerLabel: string) {
  const segs: Seg[] = [];
  const pattern: { who: Seg["who"]; at: number; ms: number }[] = [
    { who: "owner", at: 1000, ms: 2200 },
    { who: "b", at: 4000, ms: 7000 },
    { who: "owner", at: 12_000, ms: 1800 },
    { who: "c", at: 14_500, ms: 6500 },
    { who: "b", at: 21_500, ms: 7500 },
  ];
  const label = { owner: ownerLabel, b: ownerLabel === "speaker_0" ? "speaker_1" : "speaker_0", c: "speaker_2" } as const;
  let i = 0;
  for (let c = 0; c < chunks; c++) {
    for (const p of pattern) {
      const startMs = c * CHUNK_MS + p.at; // ElevenLabs audio time in this session
      segs.push({
        el_session_id: id,
        segment_index: i++,
        run_index: 0,
        speaker: label[p.who],
        who: p.who,
        start_ms: startMs,
        end_ms: startMs + p.ms,
        wall_start_at: new Date(wallStart + startMs).toISOString(),
      });
    }
  }
  return segs;
}

/** The recorder's chunks: they start a little after the socket (browser clock), 30 s each. */
function chunksFor(segs: Seg[], wallStart: number, chunks: number, firstSeq: number, confidence = 87) {
  const out: { seq: number; startedAt: number; output: IdentifyOutput }[] = [];
  for (let c = 0; c < chunks; c++) {
    const startedAt = wallStart + c * CHUNK_MS + 350; // the recorder's start-up
    const mine = segs.filter((s) => s.who === "owner" && Math.floor(s.start_ms / CHUNK_MS) === c);
    const identification = mine.map((s) => ({
      speaker: OWNER,
      diarizationSpeaker: "SPEAKER_00",
      match: OWNER,
      start: (Date.parse(s.wall_start_at!) - startedAt) / 1000 - 0.3,
      end: (Date.parse(s.wall_start_at!) + (s.end_ms! - s.start_ms) - startedAt) / 1000 + 1.6,
    }));
    out.push({ seq: firstSeq + c, startedAt, output: { identification, voiceprints: [{ speaker: "SPEAKER_00", match: OWNER, confidence: { [OWNER]: confidence } }] } });
  }
  return out;
}

/** What collectVoiceJob does per chunk, in order: turns, the shift, the placed turns. */
function collect(chunks: ReturnType<typeof chunksFor>, segs: Seg[], meetingStart: number, oldSearch = false): VoiceTurn[] {
  const placed: VoiceTurn[] = [];
  const shifts: number[] = [];
  for (const c of chunks) {
    const turns = turnsFromOutput(c.output, new Set([OWNER]));
    const lines = segs
      .map((s) => ({ key: `${s.el_session_id}:${s.segment_index}:${s.run_index}`, ...lineTime(s, meetingStart), wall: Boolean(s.wall_start_at) }))
      .filter((l) => l.startMs >= c.startedAt - 15_000 && l.startMs <= c.startedAt + CHUNK_MS + 15_000);
    const shift = oldSearch
      ? chooseShift(c.startedAt, turns, lines, priorShift(shifts), CHUNK_MS, SEARCH_MS)
      : chunkShift(c.startedAt, turns, lines, priorShift(shifts), CHUNK_MS);
    shifts.push(shift);
    placed.push(...placeTurns(c.startedAt, turns, shift));
  }
  return placed;
}

describe("Röster: two sessions, a pause, one enrolled voice at 87", () => {
  const meetingStart = T0 - 1200; // the server's clock, before the socket opened
  const s1Wall = T0;
  const s2Wall = T0 + 6 * CHUNK_MS + PAUSE_MS;
  // ElevenLabs numbers labels per session: the owner is speaker_1 first, speaker_0 after the pause.
  const s1 = session("el-session-1", s1Wall, 6, "speaker_1");
  const s2 = session("el-session-2", s2Wall, 6, "speaker_0");
  const segs = [...s1, ...s2];
  const chunks = [...chunksFor(s1, s1Wall, 6, 0), ...chunksFor(s2, s2Wall, 6, 6)];
  const keyOf = (s: Seg) => `${s.el_session_id}:${s.segment_index}:${s.run_index}`;
  const owners = segs.filter((s) => s.who === "owner");
  const others = segs.filter((s) => s.who !== "owner");

  it("lines without a browser time keep the wide search", () => {
    const turns = turnsFromOutput(chunks[0].output, new Set([OWNER]));
    const lines = s1.map((s) => ({ key: String(s.segment_index), ...lineTime(s, meetingStart), wall: false }));
    const prior = 0;
    expect(chunkShift(chunks[0].startedAt, turns, lines, prior, CHUNK_MS)).toBe(chooseShift(chunks[0].startedAt, turns, lines, prior, CHUNK_MS, SEARCH_MS));
  });

  it("names every one of the owner's lines, in both sessions, and nobody else's", () => {
    const voices = nameLines(segs, meetingStart, collect(chunks, segs, meetingStart), USERS);
    expect(owners.filter((s) => voices.lines.get(keyOf(s))?.name === "Ada Owner")).toHaveLength(owners.length);
    expect(others.filter((s) => voices.lines.has(keyOf(s)))).toHaveLength(0);
    for (const s of owners) expect(voices.lines.get(keyOf(s))).toMatchObject({ level: "match", confidence: 87 });
  });

  it("the live page's list: the owner's label in each session gets his name by voice", () => {
    const voices = nameLines(segs, meetingStart, collect(chunks, segs, meetingStart), USERS);
    const byLabel = labelVoices(segs, voices, (s) => `${s.el_session_id}::${(s as Seg).speaker}`);
    for (const key of ["el-session-1::speaker_1", "el-session-2::speaker_0"]) {
      const picked = pickName({ name: null, namedBy: null }, byLabel.get(key));
      expect(picked).toMatchObject({ name: "Ada Owner", source: "voice", needsConfirm: false });
    }
    expect(byLabel.has("el-session-1::speaker_0")).toBe(false);
    expect(byLabel.has("el-session-2::speaker_1")).toBe(false);
  });

  it("the old ±10 s search slid his turns onto the others' lines (the bug)", () => {
    const voices = nameLines(segs, meetingStart, collect(chunks, segs, meetingStart, true), USERS);
    const named = owners.filter((s) => voices.lines.has(keyOf(s))).length;
    const wrong = others.filter((s) => voices.lines.has(keyOf(s))).length;
    expect(named).toBeLessThan(owners.length / 2);
    expect(wrong).toBeGreaterThan(0);
  });

  it("a person's own naming still beats the voice (precedence unchanged)", () => {
    const voices = nameLines(segs, meetingStart, collect(chunks, segs, meetingStart), USERS);
    const byLabel = labelVoices(segs, voices, (s) => `${s.el_session_id}::${(s as Seg).speaker}`);
    expect(pickName({ name: "Someone Else", namedBy: "human" }, byLabel.get("el-session-1::speaker_1"))).toMatchObject({ name: "Someone Else", source: "human" });
  });
});

describe("Röster: a line's own voice at ≥ VOICE_OVER_HUMAN beats a person's naming of a mixed label", () => {
  const meetingStart = T0 - 1200;
  // ElevenLabs put the owner and "Gustav" under one label, and a person named it "Gustav".
  const segs = session("el-session-1", T0, 6, "speaker_1").map((s) => ({ ...s, speaker: s.who === "c" ? "speaker_2" : "speaker_0" }));
  const gustav = { name: "Gustav", namedBy: "human" as const, personId: "gggggggg-gggg-4ggg-8ggg-gggggggggggg" };
  const keyOf = (s: Seg) => `${s.el_session_id}:${s.segment_index}:${s.run_index}`;
  const shown = (confidence: number, label: Parameters<typeof pickName>[0] = gustav) => {
    const voices = nameLines(segs, meetingStart, collect(chunksFor(segs, T0, 6, 0, confidence), segs, meetingStart), USERS);
    return segs.filter((s) => s.speaker === "speaker_0").map((s) => ({ who: s.who, name: pickName(label, voices.lines.get(keyOf(s))).name }));
  };

  it("is 85", () => expect(VOICE_OVER_HUMAN).toBe(85));

  it("at 87 (and exactly 85) the owner's lines show the owner, the others stay Gustav", () => {
    for (const conf of [87, 85]) {
      const lines = shown(conf);
      expect(lines.filter((l) => l.who === "owner").every((l) => l.name === "Ada Owner")).toBe(true);
      expect(lines.filter((l) => l.who !== "owner").every((l) => l.name === "Gustav")).toBe(true);
      expect(lines.some((l) => l.who === "owner")).toBe(true);
    }
  });

  it("at 80 the person's naming stays on every line", () => {
    expect(shown(80).every((l) => l.name === "Gustav")).toBe(true);
    expect(shown(84).every((l) => l.name === "Gustav")).toBe(true);
  });

  it("at 80 an unnamed label's line still gets the voice (today's rule)", () => {
    const lines = shown(80, { name: null, namedBy: null });
    expect(lines.filter((l) => l.who === "owner").every((l) => l.name === "Ada Owner")).toBe(true);
  });

  it("a label a person split off keeps its label, even at 87", () => {
    expect(shown(87, { name: null, namedBy: "human", split: true }).every((l) => l.name === null)).toBe(true);
  });

  it("a whole label's voice (no line confidence) never beats a person's naming", () => {
    expect(pickName(gustav, { name: "Ada Owner", personId: null, level: "match" })).toMatchObject({ name: "Gustav", source: "human" });
  });
});

describe("shiftWindow: the narrow search only when most lines have browser times", () => {
  const w = (n: number, of: number) => Array.from({ length: of }, (_, i) => ({ wall: i < n }));
  it("no lines yet: the wide window (nothing proves the clock)", () => expect(shiftWindow([])).toBe(SEARCH_MS));
  it("a majority with browser times: narrow", () => {
    expect(shiftWindow(w(3, 3))).toBe(WALL_SEARCH_MS);
    expect(shiftWindow(w(3, 5))).toBe(WALL_SEARCH_MS);
  });
  it("half or fewer: wide", () => {
    expect(shiftWindow(w(2, 4))).toBe(SEARCH_MS);
    expect(shiftWindow(w(0, 4))).toBe(SEARCH_MS);
  });
});

describe("rule 0's limits: an enrolled named person, Stämmer inte", () => {
  const sure = { name: "Ada Owner", personId: "p-ada", level: "match" as const, confidence: 92 };
  it("a label named for someone with an enrolled voice keeps that name, even against a line at 92", () => {
    expect(pickName({ name: "Gustav", namedBy: "human", personId: "p-g", enrolled: true }, sure)).toMatchObject({ name: "Gustav", source: "human" });
    expect(pickName({ name: "Gustav", namedBy: "human", personId: "p-g" }, sure)).toMatchObject({ name: "Ada Owner", source: "voice" });
  });
  it("voice_off: no voice names the label or its lines, named or not", () => {
    expect(pickName({ name: "Gustav", namedBy: "human", voiceOff: true }, sure)).toMatchObject({ name: "Gustav", source: "human" });
    expect(pickName({ name: null, namedBy: null, voiceOff: true }, sure)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: "Gustav", namedBy: "round", voiceOff: true }, sure)).toMatchObject({ name: "Gustav", source: "round" });
  });
});
