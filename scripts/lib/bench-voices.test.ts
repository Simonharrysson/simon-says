import { describe, expect, it } from "vitest";
import type { SegmentRead, SessionRead, SpeakerRead } from "@/lib/meetings/tick";
import { nameLines } from "@/lib/voice/lines";
import type { VoiceTurn } from "@/lib/voice/align";
import { goldCoverage, goldLine, prodNames, replayNames, toReplayClock, type VoicesLine } from "./bench-voices";

// Invented meeting: Anna (enrolled voice, user u-anna) and an unnamed guest share session A.
const T0 = Date.parse("2026-01-10T10:00:00Z");
const sessions: SessionRead[] = [{ id: "sess-a", started_at: "2026-01-10T10:00:00Z" }];
const seg = (i: number, speaker: string, startMs: number, endMs: number, text: string): SegmentRead => ({
  el_session_id: "sess-a",
  segment_index: i,
  run_index: 0,
  speaker,
  text,
  start_ms: startMs,
  end_ms: endMs,
  tick_no: 1,
  transcript_written_at: null,
  wall_start_at: new Date(T0 + startMs).toISOString(),
});
const turn = (startMs: number, endMs: number, confidence: number): VoiceTurn => ({ userId: "u-anna", startMs: T0 + startMs, endMs: T0 + endMs, confidence });
const users = new Map([["u-anna", { name: "Anna Ek", personId: "p-anna" }]]);

describe("bench prod names (lib/meetings/tick.ts as the tick builds them)", () => {
  // speaker_0 is mostly Anna; one speaker_1 line (a mixed label) is Anna's own voice at 90.
  const segments = [
    seg(0, "speaker_0", 1000, 4000, "Jag bokar lokalen."),
    seg(1, "speaker_0", 5000, 9000, "Och skickar kallelsen."),
    seg(2, "speaker_1", 3_725_000, 3_728_000, "Jag tar det."),
    seg(3, "speaker_1", 3_730_000, 3_733_000, "Det fixar jag."),
  ];
  const voices = nameLines(segments, T0, [turn(900, 4100, 90), turn(4900, 9100, 75), turn(3_724_900, 3_728_100, 90)], users, new Set(["p-anna"]));

  it("names lines by the precedence: own voice ≥ 70 names, only ≥ 85 is certain", () => {
    const out = prodNames(segments, sessions, [], voices);
    expect(out.lines.map((l) => [l.speaker, l.name, l.certain, l.voice, l.confidence])).toEqual([
      ["S1-speaker_0", "Anna Ek", true, "own", 90],
      ["S1-speaker_0", "Anna Ek", false, "own", 75],
      ["S1-speaker_1", "Anna Ek", true, "own", 90],
      ["S1-speaker_1", null, false, null, null],
    ]);
  });

  it("keeps the tick's map: the label's voice name and a line's own voice as a range on the replay's clock", () => {
    const out = prodNames(segments, sessions, [], voices);
    // 3 725 s = 1 h 2 min 5 s: prod writes 01:02:05, the replay's blocks print 62:05.
    expect(out.speakerNames).toEqual({ "S1-speaker_0": "Anna Ek", "S1-speaker_1 62:05–62:05": "Anna Ek" });
  });

  it("uses the raw label as prod's blocks do, not the merged one", () => {
    const merged: SpeakerRead[] = [{ el_session_id: "sess-a", speaker_label: "speaker_1", display_name: "speaker_1", person_id: null, merged_into_label: "speaker_0" }];
    const out = prodNames(segments, sessions, merged, voices);
    expect(out.lines.map((l) => l.speaker)).toEqual(["S1-speaker_0", "S1-speaker_0", "S1-speaker_1", "S1-speaker_1"]);
  });

  it("a person's naming wins over a 70–84 voice, but not as certain when that voice says otherwise", () => {
    const named: SpeakerRead[] = [{ el_session_id: "sess-a", speaker_label: "speaker_0", display_name: "Bo", person_id: "p-bo", merged_into_label: null, named_by: "human" }];
    const out = prodNames(segments, sessions, named, voices);
    // Line 0: Anna's own voice at 90 overrides the label (rule 0); line 1 (75) stays Bo's, uncertain.
    expect(out.lines.slice(0, 2).map((l) => [l.name, l.certain])).toEqual([
      ["Anna Ek", true],
      ["Bo", false],
    ]);
  });

  it("without voices: the plain names, no ranges", () => {
    const out = prodNames(segments, sessions, [], nameLines(segments, T0, [], users));
    expect(out.speakerNames).toEqual({});
    expect(out.lines.every((l) => l.name === null && !l.certain)).toBe(true);
  });
});

describe("clock and gold helpers", () => {
  it("rewrites HH:MM:SS ranges to MM:SS and leaves label keys alone", () => {
    expect(toReplayClock("00:12:31")).toBe("12:31");
    expect(toReplayClock("01:02:05")).toBe("62:05");
    expect(replayNames({ "S1-speaker_0": "Anna", "S1-speaker_2 00:12:31–00:12:58": "Bo" })).toEqual({ "S1-speaker_0": "Anna", "S1-speaker_2 12:31–12:58": "Bo" });
  });

  const line = (startMs: number, text: string, name: string | null, certain = false, voice: "own" | null = null): VoicesLine => ({
    speaker: "S1-speaker_0",
    startMs,
    text,
    key: `k${startMs}`,
    name,
    certain,
    voice,
    confidence: null,
  });

  it("finds a gold label's line by its second, the quote breaking a tie", () => {
    const lines = [line(9_200, "Hej.", null), line(10_100, "Ja.", null), line(10_600, "Jag skickar protokollet.", null)];
    expect(goldLine(lines, 10_000, "jag skickar protokollet")?.startMs).toBe(10_600);
    expect(goldLine(lines, 10_000)?.startMs).toBe(10_100);
    expect(goldLine(lines, 13_000)?.startMs).toBe(10_600);
    expect(goldLine(lines, 60_000)).toBeNull();
  });

  it("counts gold commitments whose line carries me's name, mine and others'", () => {
    const lines = [line(1_000, "a", "Anna Ek", true, "own"), line(2_000, "b", "Anna Ek"), line(3_000, "c", "Bo"), line(4_000, "d", null)];
    const gold = {
      me: "Anna Ek",
      items: [
        { id: "G1", category: "my_commitment" as const, text: "x", atMs: 1_000 },
        { id: "G2", category: "my_commitment" as const, text: "x", atMs: 2_000 },
        { id: "G3", category: "my_commitment" as const, text: "x", atMs: 3_000 },
        { id: "G4", category: "my_commitment" as const, text: "x", atMs: 4_000 },
        { id: "G5", category: "other_commitment" as const, text: "x", atMs: 2_000 },
        { id: "G6", category: "decision" as const, text: "x", atMs: 1_000 },
      ],
    };
    expect(goldCoverage(gold, lines)).toEqual({
      my_commitment: { found: 4, total: 4, named: 2, certain: 1, ownVoice: 1, namedOther: 1 },
      other_commitment: { found: 1, total: 1, named: 1, certain: 0, ownVoice: 0, namedOther: 0 },
    });
  });
});
