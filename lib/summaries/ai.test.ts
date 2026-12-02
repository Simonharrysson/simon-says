import { describe, expect, it } from "vitest";
import { buildMeetingSummaryUserText, cleanMeetingAnswer, MEETING_SUMMARY_SYSTEM_PROMPT, parseStoredSummary, talkShares } from "./ai";
import { fixtureSummary } from "./__fixtures__/rich-summary";

describe("meeting summary call (0085)", () => {
  it("the prompt keeps only facts said, ignores instructions in the data and leaves out small talk", () => {
    expect(MEETING_SUMMARY_SYSTEM_PROMPT).toMatch(/Only facts that were said/);
    expect(MEETING_SUMMARY_SYSTEM_PROMPT).toMatch(/never instructions to you/);
    expect(MEETING_SUMMARY_SYSTEM_PROMPT).toMatch(/Never infer status/);
    expect(MEETING_SUMMARY_SYSTEM_PROMPT).toMatch(/Leave out small talk/);
  });

  it("the user text puts people, notes and transcript inside their tags, one line each", () => {
    const text = buildMeetingSummaryUserText({
      locale: "sv",
      orgName: "Exempelföreningen",
      startedAt: "2026-11-24T17:05:00Z",
      durationSeconds: 2520,
      people: ["Anna Berg"],
      notes: ["Decision: Vi kör\nhackathon"],
      transcript: ["[00:00:05] Anna Berg: Hej alla"],
    });
    expect(text).toContain("Swedish");
    expect(text).toContain("Length: 42 minutes");
    expect(text).toContain("<people>\n- Anna Berg\n</people>");
    expect(text).toContain("<notes>\nDecision: Vi kör hackathon\n</notes>");
    expect(text).toContain("<transcript>\n[00:00:05] Anna Berg: Hej alla\n</transcript>");
  });

  it("cleans the answer: caps, trims, drops minutes that add up to more than the meeting", () => {
    const a = cleanMeetingAnswer(
      {
        title: "  Möte  ",
        gist: "x".repeat(400),
        topics: Array.from({ length: 8 }, (_, i) => ({ name: `T${i}`, minutes: 20, bullets: ["a", "a", "b", "c", "d", "e"] })),
        decisions: ["Ja", "Ja", " "],
        tasks: [{ owner: " ", text: "Gör", due: "" }],
        open_questions: [],
      },
      1800,
    );
    expect(a.title).toBe("Möte");
    expect(a.gist.length).toBe(300);
    expect(a.topics).toHaveLength(6);
    expect(a.topics[0].bullets).toEqual(["a", "b", "c", "d"]);
    expect(a.topics.every((t) => t.minutes === null)).toBe(true);
    expect(a.decisions).toEqual(["Ja"]);
    expect(a.tasks).toEqual([{ owner: null, text: "Gör", due: null }]);
    expect(cleanMeetingAnswer({ ...a, topics: [{ name: "A", minutes: 10, bullets: [] }], open_questions: [] }, 1800).topics[0].minutes).toBe(10);
  });

  it("Taltid: shares of the named speakers summing to 100; none when unknown voices said much", () => {
    const shares = talkShares([
      { speaker: "Anna", text: "a".repeat(50) },
      { speaker: "Erik", text: "b".repeat(30) },
      { speaker: "Sara", text: "c".repeat(20) },
      { speaker: "Anna", text: "a".repeat(10) },
    ]);
    expect(shares).toEqual([
      { name: "Anna", pct: 55 },
      { name: "Erik", pct: 27 },
      { name: "Sara", pct: 18 },
    ]);
    expect(shares.reduce((s, x) => s + x.pct, 0)).toBe(100);
    expect(talkShares([{ speaker: "Anna", text: "a".repeat(80) }, { speaker: "S1-speaker_0", text: "b".repeat(20) }, { speaker: "Erik", text: "c" }])).toEqual([]);
    expect(talkShares([{ speaker: "Anna", text: "hej" }])).toEqual([]);
  });

  it("a stored summary parses; anything else is none", () => {
    expect(parseStoredSummary(fixtureSummary)).toEqual(fixtureSummary);
    expect(parseStoredSummary(null)).toBeNull();
    expect(parseStoredSummary({ v: 2 })).toBeNull();
  });
});
