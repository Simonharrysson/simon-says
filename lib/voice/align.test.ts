import { describe, expect, it } from "vitest";
import {
  chooseShift,
  dominantVoice,
  lineTime,
  placeTurns,
  priorShift,
  selfConfidence,
  selfTestOutcome,
  selfTestVerdict,
  speechSeconds,
  MIN_TEST_SPEECH_S,
  shownConfidence,
  turnsFromOutput,
  voiceLevel,
  voicesForLines,
  type ChunkTurn,
  type LineTime,
} from "./align";
import { pickName } from "./precedence";

// Fictional ids and times only.
const SIMON = "11111111-1111-4111-8111-111111111111";
const ANNA = "22222222-2222-4222-8222-222222222222";
const T0 = Date.parse("2026-11-30T10:00:00.000Z");

describe("voiceLevel (thresholds)", () => {
  it("70 and up names the line, 50–69 is a suggestion, below is nothing", () => {
    expect(voiceLevel(100)).toBe("match");
    expect(voiceLevel(70)).toBe("match");
    expect(voiceLevel(69.9)).toBe("suggest");
    expect(voiceLevel(50)).toBe("suggest");
    expect(voiceLevel(49)).toBeNull();
    expect(voiceLevel(Number.NaN)).toBeNull();
  });
});

describe("turnsFromOutput", () => {
  const labels = new Set([SIMON, ANNA]);
  it("takes the confidence of the diarized speaker the label was matched to", () => {
    const turns = turnsFromOutput(
      {
        identification: [
          { speaker: SIMON, start: 0.5, end: 9, diarizationSpeaker: "SPEAKER_00", match: SIMON },
          { speaker: ANNA, start: 9.2, end: 20, diarizationSpeaker: "SPEAKER_01", match: ANNA },
          { speaker: "SPEAKER_02", start: 20, end: 29, diarizationSpeaker: "SPEAKER_02", match: null },
        ],
        voiceprints: [
          { speaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 90, [ANNA]: 12 } },
          { speaker: "SPEAKER_01", match: ANNA, confidence: { [SIMON]: 20, [ANNA]: 61 } },
          { speaker: "SPEAKER_02", match: null, confidence: { [SIMON]: 26, [ANNA]: 8 } },
        ],
      },
      labels,
    );
    expect(turns).toEqual([
      { userId: SIMON, start: 0.5, end: 9, confidence: 90 },
      { userId: ANNA, start: 9.2, end: 20, confidence: 61 },
    ]);
  });

  it("drops a weak match (threshold 0 matches everyone), unknown labels and bad times", () => {
    const turns = turnsFromOutput(
      {
        identification: [
          { start: 0, end: 5, diarizationSpeaker: "SPEAKER_00", match: SIMON },
          { start: 5, end: 3, diarizationSpeaker: "SPEAKER_01", match: ANNA },
          { start: 6, end: 9, diarizationSpeaker: "SPEAKER_02", match: "someone-else" },
        ],
        voiceprints: [
          { speaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 26 } },
          { speaker: "SPEAKER_01", match: ANNA, confidence: { [ANNA]: 95 } },
          { speaker: "SPEAKER_02", match: "someone-else", confidence: { "someone-else": 99 } },
        ],
      },
      labels,
    );
    expect(turns).toEqual([]);
    expect(turnsFromOutput(null, labels)).toEqual([]);
    expect(turnsFromOutput({}, labels)).toEqual([]);
  });

  it("reads the real API's shape (smoke test 2026-11-30, a TTS voice then another TTS voice)", () => {
    const L = "11111111-1111-4111-8111-111111111111";
    const seg = (start: number, end: number) => ({ start, end, speaker: L, diarizationSpeaker: "SPEAKER_00", match: L, confidence: { [L]: 90 } });
    const turns = turnsFromOutput({ identification: [seg(0.005, 0.865), seg(1.205, 2.785), seg(2.905, 7.065)], voiceprints: [{ speaker: "SPEAKER_00", match: L, confidence: { [L]: 90 } }] }, new Set([L]));
    expect(turns.map((t) => [t.start, t.end, t.confidence])).toEqual([[0.005, 0.865, 90], [1.205, 2.785, 90], [2.905, 7.065, 90]]);
  });

  it("falls back to diarization[] when identification[] is missing", () => {
    const turns = turnsFromOutput(
      { diarization: [{ speaker: "SPEAKER_00", start: 1, end: 4 }], voiceprints: [{ speaker: "SPEAKER_00", match: ANNA, confidence: { [ANNA]: 77 } }] },
      labels,
    );
    expect(turns).toEqual([{ userId: ANNA, start: 1, end: 4, confidence: 77 }]);
  });
});

describe("alignment (the spike's ~5 s offset)", () => {
  // True speech in the chunk (started at T0), with pauses: Simon until 11.5 s, then Anna.
  const turns: ChunkTurn[] = [
    { userId: SIMON, start: 1, end: 5, confidence: 90 },
    { userId: SIMON, start: 5.5, end: 11.5, confidence: 90 },
    { userId: ANNA, start: 12.3, end: 18, confidence: 88 },
    { userId: ANNA, start: 18.5, end: 24, confidence: 88 },
    { userId: ANNA, start: 24.5, end: 29.5, confidence: 88 },
  ];
  // The lines as stored, 5 s late (a server-clock fallback: token mint + socket opening).
  const OFF = 5000;
  const lines: LineTime[] = [
    { key: "s1", startMs: T0 + 1000 + OFF, endMs: T0 + 5000 + OFF },
    { key: "s2", startMs: T0 + 5500 + OFF, endMs: T0 + 11_500 + OFF },
    { key: "a1", startMs: T0 + 12_300 + OFF, endMs: T0 + 18_000 + OFF },
    { key: "a2", startMs: T0 + 18_500 + OFF, endMs: T0 + 24_000 + OFF },
    { key: "a3", startMs: T0 + 24_500 + OFF, endMs: T0 + 29_500 + OFF },
  ];

  it("finds the shift that puts the change of speaker where the lines change", () => {
    const shift = chooseShift(T0, turns, lines, 0);
    expect(Math.abs(shift - OFF)).toBeLessThanOrEqual(500);
    const v = voicesForLines(lines, placeTurns(T0, turns, shift));
    expect([...v.entries()].map(([k, x]) => [k, x.userId])).toEqual([
      ["s1", SIMON],
      ["s2", SIMON],
      ["a1", ANNA],
      ["a2", ANNA],
      ["a3", ANNA],
    ]);
  });

  it("without the shift, a line across the change goes to the wrong voice: the shift matters", () => {
    const v = voicesForLines(lines, placeTurns(T0, turns, 0));
    expect(v.get("s2")?.userId).toBe(ANNA);
  });

  it("with one voice and no boundary, the prior wins", () => {
    const one: ChunkTurn[] = [{ userId: SIMON, start: 0, end: 30, confidence: 90 }];
    expect(chooseShift(T0, one, lines, 1250)).toBe(1250);
    expect(chooseShift(T0, one, lines)).toBe(0);
  });

  it("no lines or no turns: the prior", () => {
    expect(chooseShift(T0, turns, [], 750)).toBe(750);
    expect(chooseShift(T0, [], lines, -500)).toBe(-500);
  });

  it("priorShift is the median of the last five", () => {
    expect(priorShift([])).toBe(0);
    expect(priorShift([null, 4000])).toBe(4000);
    expect(priorShift([100, 5000, 4800, 5200, 4900, 5100])).toBe(5000);
    expect(priorShift([1000, 2000])).toBe(1500);
  });
});

describe("lineTime", () => {
  it("uses the browser's wall time when the line has it, else meeting start + start_ms", () => {
    expect(lineTime({ start_ms: 3000, end_ms: 5000, wall_start_at: "2026-11-30T10:00:10.000Z" }, T0)).toEqual({
      startMs: T0 + 10_000,
      endMs: T0 + 12_000,
    });
    expect(lineTime({ start_ms: 3000, end_ms: 5000, wall_start_at: null }, T0)).toEqual({ startMs: T0 + 3000, endMs: T0 + 5000 });
  });
});

describe("voicesForLines", () => {
  it("needs half of the line covered; a zero-length line needs a turn around it", () => {
    const turns = [{ userId: SIMON, startMs: T0, endMs: T0 + 1000, confidence: 80 }];
    const v = voicesForLines(
      [
        { key: "half", startMs: T0 + 500, endMs: T0 + 1500 },
        { key: "less", startMs: T0 + 600, endMs: T0 + 1500 },
        { key: "point", startMs: T0 + 200, endMs: T0 + 200 },
      ],
      turns,
    );
    expect(v.get("half")?.userId).toBe(SIMON);
    expect(v.has("less")).toBe(false);
    expect(v.get("point")?.level).toBe("match");
  });

  it("a suggestion stays a suggestion", () => {
    const v = voicesForLines([{ key: "x", startMs: T0, endMs: T0 + 1000 }], [{ userId: ANNA, startMs: T0, endMs: T0 + 1000, confidence: 55 }]);
    expect(v.get("x")?.level).toBe("suggest");
  });
});

describe("dominantVoice (one name for a label)", () => {
  const lv = (userId: string, lineMs: number, level: "match" | "suggest" = "match") => ({ userId, lineMs, level, confidence: level === "match" ? 85 : 60, overlapMs: lineMs });
  it("names a label that is mostly one voice", () => {
    expect(dominantVoice([lv(SIMON, 8000), lv(SIMON, 4000), lv(ANNA, 2000)])).toEqual({ userId: SIMON, level: "match", confidence: 85 });
  });
  it("leaves a label two people share (labels drift) unnamed", () => {
    expect(dominantVoice([lv(SIMON, 5000), lv(ANNA, 5000)])).toBeNull();
  });
  it("needs a little talk first", () => {
    expect(dominantVoice([lv(SIMON, 1500)])).toBeNull();
  });
});

describe("pickName (precedence)", () => {
  const voice = { name: "Simon", personId: "p-simon", level: "match" as const };
  const suggestion = { ...voice, level: "suggest" as const };
  it("a human's naming beats a voice", () => {
    expect(pickName({ name: "Anna", namedBy: "human" }, voice)).toMatchObject({ name: "Anna", source: "human" });
    // Rows from before 0081 have no named_by: they count as human.
    expect(pickName({ name: "Anna", namedBy: null }, voice)).toMatchObject({ name: "Anna", source: "human" });
  });
  it("a voice beats the name round", () => {
    expect(pickName({ name: "Anna", namedBy: "round" }, voice)).toMatchObject({ name: "Simon", source: "voice", needsConfirm: false });
  });
  it("a voice beats a guess waiting for Stämmer, whoever wrote it", () => {
    expect(pickName({ name: "Anna", namedBy: null, needsConfirm: true }, voice)).toMatchObject({ name: "Simon", source: "voice" });
  });
  it("Inte samma person (split): no voice names the label again, match or suggestion", () => {
    expect(pickName({ name: null, split: true }, voice)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: null, split: true }, suggestion)).toMatchObject({ name: null, source: "label" });
    // A person naming it afterwards is what counts.
    expect(pickName({ name: "Anna", namedBy: "human", split: false }, voice)).toMatchObject({ name: "Anna", source: "human" });
  });
  it("the name round beats the label; a suggestion only fills a gap, as a question", () => {
    expect(pickName({ name: "Anna", namedBy: "round" }, suggestion)).toMatchObject({ name: "Anna", source: "round" });
    expect(pickName({ name: null }, suggestion)).toMatchObject({ name: "Simon", source: "suggest", needsConfirm: true });
    expect(pickName({ name: null }, null)).toMatchObject({ name: null, source: "label" });
  });
});

describe("Testa: selfConfidence / selfTestOutcome", () => {
  it("takes the best confidence for the user's own label only, and the meeting bars", () => {
    const out = {
      voiceprints: [
        { speaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 71.6 } },
        { speaker: "SPEAKER_01", match: SIMON, confidence: { [SIMON]: 40 } },
        { speaker: "SPEAKER_02", match: ANNA, confidence: { [ANNA]: 99 } },
      ],
    };
    expect(selfConfidence(out, SIMON)).toBe(72);
    expect(selfConfidence({ voiceprints: [{ speaker: "SPEAKER_00", match: ANNA, confidence: { [ANNA]: 99 } }] }, SIMON)).toBe(0);
    expect(selfConfidence(null, SIMON)).toBe(0);
    expect(selfConfidence({ voiceprints: [{ speaker: "SPEAKER_00", confidence: { [SIMON]: "90" } }] } as never, SIMON)).toBe(0);
    expect(selfTestOutcome(70)).toBe("match");
    expect(selfTestOutcome(69)).toBe("near");
    expect(selfTestOutcome(50)).toBe("near");
    expect(selfTestOutcome(49)).toBe("miss");
  });

  it("shows the score only in steps of 10, never across a band's bar", () => {
    expect(shownConfidence(92)).toBe(90);
    expect(shownConfidence(100)).toBe(100);
    expect(shownConfidence(70)).toBe(70);
    expect(shownConfidence(69)).toBe(60);
    expect(shownConfidence(50)).toBe(50);
    expect(shownConfidence(49)).toBe(40);
    expect(shownConfidence(3)).toBe(0);
  });

  // Prod, 2026-12-06: the test clip held ~4.3 s of speech and pyannote answered 16 for the user's
  // own fresh voiceprint, shown as "10 % säker". Reproduced with synthetic voices: against a full
  // four-sentence voiceprint, 4.7 s of speech scored 16 (the same as a different speaker), 6.2 s
  // scored 26, 8.7 s scored 90. Too little speech says nothing about the voice: never a verdict.
  const prodShape = {
    diarization: [
      { start: 0.725, end: 1.785, speaker: "SPEAKER_00" },
      { start: 2.405, end: 3.485, speaker: "SPEAKER_00" },
      { start: 3.565, end: 4.945, speaker: "SPEAKER_00" },
      { start: 5.565, end: 6.165, speaker: "SPEAKER_00" },
    ],
    identification: [{ start: 0.725, end: 6.165, speaker: SIMON, diarizationSpeaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 16 } }],
    voiceprints: [{ speaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 16 } }],
  };

  it("a clip with too little speech is no verdict: not 'not recognised, 10 %'", () => {
    expect(speechSeconds(prodShape)).toBeCloseTo(4.12, 2);
    const v = selfTestVerdict(prodShape, SIMON);
    expect(v.outcome).toBe("short");
    expect(v).not.toHaveProperty("confidence");
  });

  it("enough speech gets the meeting bars and the stepped score", () => {
    const long = { diarization: [{ start: 0.5, end: 0.5 + MIN_TEST_SPEECH_S, speaker: "SPEAKER_00" }], voiceprints: [{ speaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 92 } }] };
    expect(selfTestVerdict(long, SIMON)).toEqual({ outcome: "match", confidence: 90 });
    const other = { ...long, voiceprints: [{ speaker: "SPEAKER_00", match: SIMON, confidence: { [SIMON]: 16 } }] };
    expect(selfTestVerdict(other, SIMON)).toEqual({ outcome: "miss", confidence: 10 });
  });

  it("counts overlapping speech once and ignores bad turns", () => {
    expect(
      speechSeconds({
        diarization: [
          { start: 0, end: 4, speaker: "SPEAKER_00" },
          { start: 3, end: 5, speaker: "SPEAKER_01" },
          { start: 7, end: 6, speaker: "SPEAKER_00" },
          { start: "x", end: 9, speaker: "SPEAKER_00" } as never,
        ],
      }),
    ).toBe(5);
    expect(speechSeconds(null)).toBe(0);
  });
});
