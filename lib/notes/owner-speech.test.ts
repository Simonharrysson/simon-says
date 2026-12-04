import { describe, expect, it } from "vitest";
import { firstPersonPromise, inferOwners, withInferredOwners, type OwnerItem, type OwnerLine } from "./owner-speech";

// Fictional lines and people only.

describe("firstPersonPromise", () => {
  it.each([
    ["Jag skickar länken till alla i kväll.", "Skicka länken till alla"],
    ["Okej, jag tar det.", "Ta fram budgeten"],
    ["Jag fixar fikat till nästa gång", "Fixa fika"],
    ["Jag bokar lokalen på fredag.", "Boka lokalen"],
    ["Jag ska mejla kassören.", "Mejla kassören om fakturan"],
    ["Jag kan ta hand om inbjudan.", "Skicka inbjudan"],
    ["Jag kommer att ringa vaktmästaren.", "Ring vaktmästaren"],
    ["Lokalen bokar jag.", "Boka lokalen"],
    ["Bra, det fixar jag!", "Fixa projektorn"],
    ["Ja. Jag ordnar priserna.", "Ordna priser till tävlingen"],
    ["Sara skickar protokollet, jag bokar lokalen.", "Boka lokalen"],
    ["I'll send the invite tonight.", "Send the invite"],
    ["I will book the room.", "Book a room for March"],
    ["I'm going to call the venue.", "Call the venue"],
    // a promise for after the meeting still counts
    ["Jag skickar mejlet direkt efter mötet.", "Skicka mejlet till medlemmarna"],
  ])("yes: %s (%s)", (line, task) => expect(firstPersonPromise(line, task)).toBe(true));

  it.each([
    // reported speech, another person as subject, the wrong task
    ["Hon sa: jag fixar det.", "Fixa fika"],
    ["Anna sa att jag tar det.", "Ta fram budgeten"],
    ["Jag håller med, Erik bokar lokalen.", "Boka lokalen"],
    ["Sara skickar protokollet, jag bokar lokalen.", "Skicka protokollet"],
    ["I can see the problem.", "Fix the problem"],
    ["He said I'll send it.", "Send the invite"],
    ["Okej, jag tar det.", "Boka lokalen"],
    ["Jag bokar lokalen.", ""],
    // "vi", someone else, shared
    ["Vi skickar länken i kväll.", "Skicka länken"],
    ["Vi tar det på nästa möte.", "Ta fram budgeten"],
    ["Kan du skicka länken?", "Skicka länken"],
    ["Jag och Erik tar det.", "Ta fram budgeten"],
    ["Jag bokar lokalen om du skickar listan.", "Boka lokalen"],
    ["We'll send it tomorrow.", "Send the invite"],
    // questions
    ["Ska jag skicka ut länken till alla?", "Skicka länken"],
    ["Ska jag skicka ut länken till alla", "Skicka länken"],
    ["Bokar jag lokalen eller?", "Boka lokalen"],
    ["Should I book the room?", "Book the room"],
    ["I'll send the invite?", "Send the invite"],
    // negation
    ["Jag bokar inte lokalen.", "Boka lokalen"],
    ["Jag hinner inte, jag skickar aldrig länken.", "Skicka länken"],
    ["I won't send the invite.", "Send the invite"],
    ["I will not book the room.", "Book the room"],
    // past tense
    ["Jag skickade länken i går.", "Skicka länken"],
    ["Jag har redan bokat lokalen.", "Boka lokalen"],
    ["I sent the invite yesterday.", "Send the invite"],
    // done in the meeting itself: no task for after it
    ["Jag skickar mejlet nu.", "Skicka mejlet till medlemmarna"],
    ["Jag lägger in det nu medan vi pratar.", "Lägga in datumen i kalendern"],
    ["Jag bokar redan lokalen här.", "Boka lokalen"],
    ["I'll send it now.", "Send the invite"],
    ["I'll book the room already.", "Book the room"],
    // opinions and wishes
    ["Jag tycker att vi skickar länken.", "Skicka länken"],
    ["Jag tror att Erik bokar lokalen.", "Boka lokalen"],
    ["I think Anna should book the room.", "Book the room"],
    // maybe, if, would
    ["Jag kanske skickar länken.", "Skicka länken"],
    ["Jag bokar nog lokalen.", "Boka lokalen"],
    ["Om ingen annan vill, så bokar jag lokalen.", "Boka lokalen"],
    ["Jag skulle kunna boka lokalen.", "Boka lokalen"],
    ["I could send the invite.", "Send the invite"],
    ["Maybe I'll book the room.", "Book the room"],
    ["If nobody else does, I'll call the venue.", "Call the venue"],
    // no promise at all
    ["Länken ska skickas till alla.", "Skicka länken"],
    ["Leave it to me.", "Book the room"],
    ["Det är bra.", "Boka lokalen"],
    ["", "Boka lokalen"],
  ])("no: %s (%s)", (line, task) => expect(firstPersonPromise(line, task)).toBe(false));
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
  const task = (id: string, sources: string[] | undefined, over: Partial<OwnerItem> = {}): OwnerItem => ({
    id,
    section: "action",
    text: "Boka lokalen",
    sources,
    ...over,
  });

  it("the certain speaker of a first-person source line owns the task; withInferredOwners sets it", () => {
    const items = [task("n1", ["s:1:0"]), task("n2", ["s:2:0"]), { id: "n3", section: "decision", text: "Boka lokalen", sources: ["s:1:0"] }];
    const lines = [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Vi bokar lokalen.")];
    expect(inferOwners(items, lines)).toEqual([{ id: "n1", owner: "Anna Berg", personId: "p-anna" }]);
    const out = withInferredOwners(items, lines);
    expect(out.items.map((i) => i.owner)).toEqual(["Anna Berg", undefined, undefined]);
    expect(withInferredOwners(items, []).items).toBe(items);
  });

  it("never from an uncertain or unnamed speaker", () => {
    const items = [task("n1", ["s:1:0"])];
    expect(inferOwners(items, [line("s:1:0", "Jag bokar lokalen.", { certain: false })])).toEqual([]);
    expect(inferOwners(items, [line("s:1:0", "Jag bokar lokalen.", { named: false, certain: false, speaker: "S1-speaker_3", personId: null })])).toEqual([]);
  });

  it("never when the sources point at two people, or one of the promises is uncertain", () => {
    const items = [task("n1", ["s:1:0", "s:2:0"])];
    const erik = { speaker: "Erik Lund", personId: "p-erik" };
    expect(inferOwners(items, [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Lokalen bokar jag.", erik)])).toEqual([]);
    expect(inferOwners(items, [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Jag bokar lokalen.", { ...erik, certain: false })])).toEqual([]);
    // A source line that isn't a promise doesn't count against it.
    expect(inferOwners(items, [line("s:1:0", "Jag bokar lokalen."), line("s:2:0", "Bra idé.", erik)])).toEqual([{ id: "n1", owner: "Anna Berg", personId: "p-anna" }]);
  });

  it("only open tasks: no owner yet, not carried, not a copy, with sources", () => {
    const lines = [line("s:1:0", "Jag bokar lokalen.")];
    for (const over of [{ owner: "Sara" }, { carried: true }, { copyOf: "n0" }, { section: "decision" }]) {
      expect(inferOwners([task("n1", ["s:1:0"], over)], lines)).toEqual([]);
    }
    expect(inferOwners([task("n1-t", ["s:1:0"])], lines)).toEqual([]);
    expect(inferOwners([task("n1", undefined)], lines)).toEqual([]);
    expect(inferOwners([task("n1", ["s:9:0"])], lines)).toEqual([]);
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
