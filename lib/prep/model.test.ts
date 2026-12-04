import { describe, expect, it } from "vitest";
import { ENKEL, STANDARD, VECKOMOTE } from "@/lib/formats/standard";
import { buildDocument } from "@/lib/document/model";
import { outlineAnchors } from "@/lib/privat/docless";
import { nextMeetingState } from "@/lib/meetings/next-meeting";
import { previewBlocks } from "@/lib/meetings/start-preview";
import { addGoal, addItem, FOLLOWUP_ID, prepFitsAudience, prepIsForMeeting, startGroup, initialItems, moveItem, normalizeItems, pickPrep, readItems, prepOutline, removeItem, renameItem, setNote, slotFor, withPending, type PrepItem } from "./model";

// Förbered möte, in the app (0096): the pure rules the editor, the routes, the start and the card share.

const vecko = initialItems(VECKOMOTE);
const labels = (items: PrepItem[]) => items.map((i) => i.label);

describe("initialItems", () => {
  it("a format's own items, its follow-up where it has one", () => {
    // One catch-all: the format's own "Övrigt", no "Övriga punkter" beside it.
    expect(labels(vecko)).toEqual(["Godkänn dagordning", "Från förra veckan", "Övrigt"]);
    expect(vecko.find((i) => i.role === "followup")?.id).toBe(FOLLOWUP_ID);
  });

  it("Standard and Tom get Från förra veckan first (after the procedural opening)", () => {
    expect(labels(initialItems(ENKEL))).toEqual(["Från förra veckan", "Övriga punkter"]);
    expect(labels(initialItems(STANDARD.tom))[0]).toBe("Från förra veckan");
    const styrelse = labels(initialItems(STANDARD.styrelseprotokoll));
    expect(styrelse.indexOf("Från förra veckan")).toBe(styrelse.indexOf("Godkännande av dagordning") + 1);
  });
});

describe("editing", () => {
  it("adds a point before the closing items and Övriga punkter; never an empty one", () => {
    const next = addItem(vecko, "  Budget   för våren ", "a:1");
    expect(labels(next)).toEqual(["Godkänn dagordning", "Från förra veckan", "Budget för våren", "Övrigt"]);
    // A format's own catch-all kept as a topic ("Övriga frågor") also stays after the new point.
    const own: PrepItem[] = [
      { id: "f:1", label: "Mötets öppnande", role: "procedural" },
      { id: "f:2", label: "Övriga frågor", role: "topic" },
    ];
    expect(labels(addItem(own, "Budget", "a:9"))).toEqual(["Mötets öppnande", "Budget", "Övriga frågor"]);
    expect(addItem(vecko, "   ", "a:2")).toBe(vecko);
    expect(labels(addItem(initialItems(ENKEL), "Vårfest", "a:3"))).toEqual(["Från förra veckan", "Vårfest", "Övriga punkter"]);
  });

  it("moves, renames, notes and removes; Från förra veckan stays and keeps its name", () => {
    let items = addItem(vecko, "Budget", "a:1");
    items = moveItem(items, "a:1", -1);
    expect(labels(items).slice(0, 3)).toEqual(["Godkänn dagordning", "Budget", "Från förra veckan"]);
    expect(moveItem(items, "f:1", -1)).toBe(items);
    items = renameItem(items, "a:1", "Budget 2027");
    items = renameItem(items, FOLLOWUP_ID, "Något annat");
    expect(labels(items)).toContain("Budget 2027");
    expect(labels(items)).toContain("Från förra veckan");
    items = setNote(items, "a:1", "Anna visar siffrorna");
    expect(items.find((i) => i.id === "a:1")?.note).toBe("Anna visar siffrorna");
    items = setNote(items, "a:1", "");
    expect(items.find((i) => i.id === "a:1")).not.toHaveProperty("note");
    expect(removeItem(items, FOLLOWUP_ID)).toEqual(items);
    expect(labels(removeItem(items, "a:1"))).not.toContain("Budget 2027");
  });

  it("a goal is added once, as a point that remembers its goal", () => {
    const goal = { id: "aaaaaaaa-0000-4000-8000-000000000001", label: "Mål: Fler medlemmar" };
    const once = addGoal(vecko, goal);
    expect(once.find((i) => i.goalId === goal.id)?.label).toBe("Mål: Fler medlemmar");
    expect(addGoal(once, goal)).toBe(once);
  });

  it("a point typed but never added still goes on the agenda", () => {
    expect(labels(withPending(vecko, "Rekrytering", "a:9"))).toContain("Rekrytering");
    expect(withPending(vecko, "  ", "a:9")).toBe(vecko);
  });
});

describe("readItems: a prep saved before one catch-all per agenda", () => {
  const saved = [
    { id: "f:1", label: "Godkänn dagordning", role: "procedural" },
    { id: "followup", label: "Från förra veckan", role: "followup" },
    { id: "a:1", label: "Budget", role: "topic", note: "Anna visar siffrorna" },
    { id: "f:3", label: "Övriga punkter", role: "topic" },
    { id: "f:4", label: "Övrigt", role: "other" },
  ];

  it("drops the untouched default Övriga punkter beside the format's own Övrigt", () => {
    expect(readItems(saved).map((i) => i.label)).toEqual(["Godkänn dagordning", "Från förra veckan", "Budget", "Övrigt"]);
    expect(readItems(saved).find((i) => i.id === "a:1")?.note).toBe("Anna visar siffrorna");
  });

  it("keeps it when anything was written there, or when it is the only catch-all", () => {
    const noted = saved.map((i) => (i.id === "f:3" ? { ...i, note: "Julfikan" } : i));
    expect(readItems(noted).map((i) => i.label)).toContain("Övriga punkter");
    const added = saved.map((i) => (i.id === "f:3" ? { ...i, id: "a:7" } : i));
    expect(readItems(added).map((i) => i.label)).toContain("Övriga punkter");
    const alone = saved.filter((i) => i.id !== "f:4");
    expect(readItems(alone).map((i) => i.label)).toEqual(["Godkänn dagordning", "Från förra veckan", "Budget", "Övriga punkter"]);
    // "Föregående protokoll" (role other) is no catch-all.
    const previous = saved.map((i) => (i.id === "f:4" ? { ...i, label: "Föregående protokoll" } : i));
    expect(readItems(previous).map((i) => i.label)).toContain("Övriga punkter");
  });
});

describe("normalizeItems (the request body)", () => {
  it("cleans text and keeps notes; drops cleared points", () => {
    const out = normalizeItems([
      { id: "followup", label: "x", role: "followup" },
      { id: "a:1", label: " Budget\u0000 ", role: "topic", note: "rad 1\n\n\n\nrad 2" },
      { id: "a:2", label: "   ", role: "topic" },
    ]);
    expect(out).toEqual([
      { id: "followup", label: "Från förra veckan", role: "followup" },
      { id: "a:1", label: "Budget", role: "topic", note: "rad 1\n\nrad 2" },
    ]);
  });

  it("refuses malformed bodies", () => {
    expect(normalizeItems(null)).toBeNull();
    expect(normalizeItems([{ id: "a", label: "A", role: "boss" }])).toBeNull();
    expect(normalizeItems([{ id: "a b", label: "A", role: "topic" }])).toBeNull();
    expect(normalizeItems([{ id: "a", label: "A", role: "topic" }, { id: "a", label: "B", role: "topic" }])).toBeNull();
    expect(normalizeItems([{ id: "x", label: "A", role: "followup" }, { id: "y", label: "B", role: "followup" }])).toBeNull();
    expect(normalizeItems([{ id: "g", label: "A", role: "topic", goalId: "not-a-uuid" }])).toBeNull();
    expect(normalizeItems(Array.from({ length: 41 }, (_, i) => ({ id: `a:${i}`, label: "A", role: "topic" })))).toBeNull();
  });
});

describe("which prep a meeting has (the card and the start screen)", () => {
  const p = (slot: string, date: string, used: string | null = null) => ({ slot, meeting_date: date, used_at: used });

  it("a meeting from an event: only that event's prep; without one: only the day's; never a used one", () => {
    const preps = [p("date:2026-12-08", "2026-12-08"), p("event:ev1", "2026-12-08")];
    expect(pickPrep(preps, { eventId: "ev1", date: "2026-12-08" })?.slot).toBe("event:ev1");
    // Event A never takes event B's agenda, nor the day's, on the same day.
    expect(pickPrep(preps, { eventId: "ev2", date: "2026-12-08" })).toBeNull();
    expect(pickPrep(preps, { date: "2026-12-08" })?.slot).toBe("date:2026-12-08");
    expect(pickPrep([p("event:ev1", "2026-12-08")], { date: "2026-12-08" })).toBeNull();
    expect(pickPrep([p("event:ev1", "2026-12-08", "2026-12-08T17:00:00Z")], { eventId: "ev1", date: "2026-12-08" })).toBeNull();
  });

  it("slots", () => {
    expect(slotFor({ date: "2026-12-08" })).toBe("date:2026-12-08");
    expect(slotFor({ eventId: "ev1", date: "2026-12-08" })).toBe("event:ev1");
  });
});

describe("the meeting starts from it", () => {
  it("the outline: ag-1 … in order, roles as prepared, notes kept", () => {
    const items = setNote(addItem(vecko, "Budget", "a:1"), "a:1", "Anna visar siffrorna");
    expect(prepOutline(items)).toEqual([
      { key: "ag-1", label: "Godkänn dagordning", role: "procedural" },
      { key: "ag-2", label: "Från förra veckan", role: "followup" },
      { key: "ag-3", label: "Budget", role: "topic", note: "Anna visar siffrorna" },
      { key: "ag-4", label: "Övrigt", role: "other" },
    ]);
  });

  it("the document shows a prepared note under its heading (never as a line); the notes engine reads it as human text", () => {
    const outline = prepOutline(setNote(addItem(vecko, "Budget", "a:1"), "a:1", "Anna visar siffrorna"));
    const meeting = { id: "m1", started_at: "2026-12-08T17:00:00Z", agenda_outline: outline, agenda_roles: Object.fromEntries(outline.map((o) => [o.key, o.role])), layout: "format" as const };
    const doc = buildDocument({ meeting, rows: [], profile: VECKOMOTE });
    const budget = doc.groups.find((g) => g.label === "Budget");
    expect(budget?.note).toBe("Anna visar siffrorna");
    expect(budget?.lines).toEqual([]);
    expect(doc.groups.find((g) => g.label === "Övrigt")).not.toHaveProperty("note");
    expect(outlineAnchors(meeting).find((a) => a.label === "Budget")?.humanText).toBe("Anna visar siffrorna");
  });
});

describe("the Nästa möte card", () => {
  it("a prepared Standard meeting shows its points, not the topic page", () => {
    const blocks = previewBlocks({ profile: ENKEL, items: [{ label: "Från förra veckan" }, { label: "Vårfest" }], date: "2026-12-08" });
    expect(blocks.filter((b) => b.type === "item").map((b) => (b as { text: string }).text)).toEqual(["Från förra veckan", "Vårfest"]);
    expect(previewBlocks({ profile: ENKEL, date: "2026-12-08" }).some((b) => b.type === "topic")).toBe(true);
  });

  it("a prep made for a calendar event is that event's, also with another event the same day", () => {
    const state = nextMeetingState({
      meetings: [],
      prepared: [{ date: "2026-12-08", time: "18:00", eventId: "ev2", title: "Styrelsemöte", items: ["Vårfest"] }],
      events: [
        { id: "ev1", title: "Lunch", date: "2026-12-08", time: "12:00", now: false },
        { id: "ev2", title: "Styrelsemöte", date: "2026-12-08", time: "18:00", now: false },
      ],
      now: new Date("2026-12-04T10:00:00Z"),
      today: "2026-12-04",
      canPrepare: true,
    });
    expect(state.kind).toBe("prepared");
    expect(state.kind === "prepared" && state.event?.id).toBe("ev2");
  });
});

describe("starting from it (the security review's rules)", () => {
  it("only the meeting it was prepared for: exactly its calendar event, else (no event) its day", () => {
    const evA = { slot: "event:evA", meeting_date: "2026-12-08" };
    const day = { slot: "date:2026-12-08", meeting_date: "2026-12-08" };
    // Moved event: still its own (the slot, not the stored day).
    expect(prepIsForMeeting(evA, { calendarEventId: "evA", today: "2026-12-04" })).toBe(true);
    // Event B the same day never takes event A's agenda, nor the day's.
    expect(prepIsForMeeting(evA, { calendarEventId: "evB", today: "2026-12-08" })).toBe(false);
    expect(prepIsForMeeting(day, { calendarEventId: "evB", today: "2026-12-08" })).toBe(false);
    // No event: never an event's agenda; the day's on its day only.
    expect(prepIsForMeeting(evA, { calendarEventId: null, today: "2026-12-08" })).toBe(false);
    expect(prepIsForMeeting(day, { calendarEventId: null, today: "2026-12-08" })).toBe(true);
    expect(prepIsForMeeting(day, { calendarEventId: null, today: "2026-12-04" })).toBe(false);
  });

  it("a whole-org agenda only for a whole-org meeting (no group, not private, no customer)", () => {
    const whole = { group_id: null, private: false };
    expect(prepFitsAudience(whole, { groupId: null, private: false, customerId: null })).toBe(true);
    expect(prepFitsAudience(whole, { groupId: "g1", private: false, customerId: null })).toBe(false);
    expect(prepFitsAudience(whole, { groupId: null, private: true, customerId: null })).toBe(false);
    expect(prepFitsAudience(whole, { groupId: null, private: false, customerId: "c1" })).toBe(false);
  });

  it("the card shows a calendar event's agenda on the event's day as it is now (it moved)", () => {
    const state = nextMeetingState({
      meetings: [],
      prepared: [{ date: "2026-12-08", time: "18:00", eventId: "ev1", items: ["Vårfest"] }],
      events: [{ id: "ev1", title: "Styrelsemöte", date: "2026-12-10", time: "19:00", now: false }],
      now: new Date("2026-12-04T10:00:00Z"),
      today: "2026-12-04",
      canPrepare: true,
    });
    expect(state.kind === "prepared" && [state.prepared.date, state.prepared.time]).toEqual(["2026-12-10", "19:00"]);
  });
});

describe("the start screen's group (Möte för)", () => {
  it("the whole org when a whole-org agenda was prepared for this meeting, else the starter's own group", () => {
    expect(startGroup("g-mine", { group_id: null, private: false })).toBeNull();
    expect(startGroup("g-mine", null)).toBe("g-mine");
    expect(startGroup("g-mine", { group_id: "g-other", private: false })).toBe("g-mine");
    expect(startGroup("g-mine", { group_id: null, private: true })).toBe("g-mine");
    expect(startGroup(null, null)).toBeNull();
  });
});
