import { describe, expect, it } from "vitest";
import { firstPersonPromise, inferOwners, type OwnerLine, type OwnerRow } from "./owner-speech";

// Fictional lines and people only.

describe("firstPersonPromise", () => {
  it.each([
    "Jag skickar länken till alla i kväll.",
    "Okej, jag tar det.",
    "Jag fixar fikat till nästa gång",
    "Jag bokar lokalen på fredag.",
    "Jag ska mejla kassören.",
    "Jag kan ta hand om det.",
    "Jag kommer att ringa vaktmästaren.",
    "Det tar jag.",
    "Bra, det fixar jag!",
    "Den kan jag ta.",
    "Ja. Jag ordnar det.",
    "I'll send the invite tonight.",
    "I will book the room.",
    "I'm going to call the venue.",
    "Leave it to me.",
  ])("yes: %s", (line) => expect(firstPersonPromise(line)).toBe(true));

  it.each([
    // "vi", someone else, shared
    "Vi skickar länken i kväll.",
    "Vi tar det på nästa möte.",
    "Kan du skicka länken?",
    "Jag och Erik tar det.",
    "Jag tar det om du bokar lokalen.",
    "We'll send it tomorrow.",
    // questions
    "Ska jag skicka ut till alla?",
    "Ska jag skicka ut till alla",
    "Tar jag det eller?",
    "Should I book the room?",
    "I'll send it?",
    // negation
    "Jag tar inte det.",
    "Jag hinner inte, jag skickar aldrig sådant.",
    "I won't send it.",
    "I will not book it.",
    // past tense
    "Jag skickade länken i går.",
    "Jag har redan bokat lokalen.",
    "Jag tog det förra veckan.",
    "I sent it yesterday.",
    // opinions and wishes
    "Jag tycker att vi skickar länken.",
    "Jag tror att Erik tar det.",
    "I think Anna should book it.",
    // maybe, if, would
    "Jag kanske skickar den.",
    "Jag tar nog det.",
    "Om ingen annan vill så tar jag det.",
    "Jag skulle kunna boka lokalen.",
    "I could send it.",
    "Maybe I'll book it.",
    "If nobody else does, I'll call them.",
    // nothing first-person at all
    "Länken ska skickas till alla.",
    "Det är bra.",
    "",
  ])("no: %s", (line) => expect(firstPersonPromise(line)).toBe(false));
});

describe("inferOwners", () => {
  const line = (key: string, text: string, over: Partial<OwnerLine> = {}): OwnerLine => ({
    key,
    speaker: "Anna Berg",
    text,
    named: true,
    certain: true,
    personId: "p-anna",
    ...over,
  });
  const task = (id: string, sources: string[] | null, over: Partial<OwnerRow> = {}): OwnerRow => ({
    id,
    section: "action",
    kind: "task",
    owner: null,
    source_segment_ids: sources,
    ...over,
  });

  it("the certain speaker of a first-person source line owns the task, with its tasks copy", () => {
    const rows = [task("n1", ["s:1:0"]), task("n1-t", ["s:1:0"], { copy_of: "n1" }), task("n2", ["s:2:0"])];
    const lines = [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Vi bokar lokalen.")];
    expect(inferOwners(rows, lines)).toEqual([{ ids: ["n1", "n1-t"], owner: "Anna Berg", personId: "p-anna" }]);
  });

  it("never from an uncertain or unnamed speaker", () => {
    const rows = [task("n1", ["s:1:0"])];
    expect(inferOwners(rows, [line("s:1:0", "Jag bokar lokalen.", { certain: false })])).toEqual([]);
    expect(inferOwners(rows, [line("s:1:0", "Jag bokar lokalen.", { named: false, certain: false, speaker: "S1-speaker_3", personId: null })])).toEqual([]);
  });

  it("never when the sources point at two people, or one of the promises is uncertain", () => {
    const rows = [task("n1", ["s:1:0", "s:2:0"])];
    const erik = { speaker: "Erik Lund", personId: "p-erik" };
    expect(inferOwners(rows, [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Jag tar det.", erik)])).toEqual([]);
    expect(inferOwners(rows, [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Jag tar det.", { ...erik, certain: false })])).toEqual([]);
    // A source line that isn't a promise doesn't count against it.
    expect(inferOwners(rows, [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Bra idé.", erik)])).toEqual([
      { ids: ["n1"], owner: "Anna Berg", personId: "p-anna" },
    ]);
  });

  it("only open tasks: no owner yet, not locked, deleted, carried or without sources; never a decision", () => {
    const lines = [line("s:1:0", "Jag bokar lokalen.")];
    for (const over of [{ owner: "Sara" }, { locked: true }, { deleted_by_human: true }, { carried_from_id: "n9" }, { kind: "decision", section: "decision" }]) {
      expect(inferOwners([task("n1", ["s:1:0"], over)], lines)).toEqual([]);
    }
    expect(inferOwners([task("n1", null)], lines)).toEqual([]);
    expect(inferOwners([task("n1", ["s:9:0"])], lines)).toEqual([]);
    // A copy someone locked keeps its own owner (none): only the task itself is filled.
    expect(inferOwners([task("n1", ["s:1:0"]), task("n1-t", ["s:1:0"], { copy_of: "n1", locked: true })], lines)).toEqual([
      { ids: ["n1"], owner: "Anna Berg", personId: "p-anna" },
    ]);
  });
});

describe("the meeting page's hint (buildOrgMeeting)", async () => {
  const { buildOrgMeeting } = await import("@/lib/home/meeting");
  const row = (over: Record<string, unknown> = {}) => ({
    meeting_id: "m1",
    id: "n1",
    section: "action" as const,
    kind: "task" as const,
    text: "Boka lokalen",
    owner: "Anna Berg",
    owner_inferred: "Anna Berg",
    due: null,
    locked: false,
    deleted_by_human: false,
    last_rendered_text: null,
    range_name: null,
    position: 0,
    ...over,
  });
  const page = (r: ReturnType<typeof row>) =>
    buildOrgMeeting({
      userId: "u1",
      org: { id: "o1", name: "Föreningen" },
      meeting: { id: "m1", org_id: "o1", started_at: "2026-12-01T17:00:00Z", status: "done", started_by: "u1" },
      role: "member",
      rows: [r],
      people: [],
    }).tasks[0];

  it("says the owner came from what they said, only while nobody changed it", () => {
    expect(page(row()).ownerFromSpeech).toBe(true);
    expect(page(row({ owner: "Erik Lund" })).ownerFromSpeech).toBeUndefined();
    expect(page(row({ owner_inferred: null })).ownerFromSpeech).toBeUndefined();
    expect(page(row({ locked: true })).ownerFromSpeech).toBeUndefined();
  });
});
