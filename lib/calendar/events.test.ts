import { describe, expect, it } from "vitest";
import {
  unmatchedGuests,
  cleanTitle,
  eventForNow,
  isNow,
  matchAttendees,
  matchesFilter,
  otherAttendees,
  parseEvent,
  parseMeetingEvent,
  stockholmDateTime,
  upcomingEvents,
  type CalendarEvent,
} from "./events";

const ev = (id: string, start: string, end: string, title = "Styrelsemöte"): CalendarEvent => ({ id, title, start, end, attendees: [] });

describe("cleanTitle", () => {
  it("keeps one line without control characters, capped", () => {
    expect(cleanTitle("  Styrelse\nmöte\t\u0007 ")).toBe("Styrelse möte");
    expect(cleanTitle(42)).toBe("");
    const long = cleanTitle("a".repeat(300));
    expect(long.length).toBe(120);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("parseEvent", () => {
  it("keeps timed events with their guests, drops rooms", () => {
    const e = parseEvent({
      id: "e1",
      summary: "Möte",
      start: { dateTime: "2026-12-02T18:00:00+01:00" },
      end: { dateTime: "2026-12-02T19:00:00+01:00" },
      attendees: [
        { email: "Anna@Example.com", displayName: "Anna Berg", responseStatus: "accepted" },
        { email: "rum@resource.calendar.google.com", resource: true },
      ],
    });
    expect(e).toEqual({
      id: "e1",
      title: "Möte",
      start: "2026-12-02T17:00:00.000Z",
      end: "2026-12-02T18:00:00.000Z",
      attendees: [{ email: "anna@example.com", name: "Anna Berg", response: "accepted" }],
    });
  });
  it("skips cancelled and all-day events", () => {
    expect(parseEvent({ id: "x", status: "cancelled", start: { dateTime: "2026-12-02T18:00:00Z" }, end: { dateTime: "2026-12-02T19:00:00Z" } })).toBeNull();
    expect(parseEvent({ id: "x", start: { date: "2026-12-02" }, end: { date: "2026-12-03" } })).toBeNull();
    expect(parseEvent(null)).toBeNull();
  });
});

describe("filter, now and upcoming", () => {
  const now = new Date("2026-12-02T17:00:00Z");
  it("matches the filter case-insensitively; empty passes everything", () => {
    expect(matchesFilter("Styrelsemöte", "MÖTE")).toBe(true);
    expect(matchesFilter("Lunch", "möte")).toBe(false);
    expect(matchesFilter("Lunch", "")).toBe(true);
    expect(matchesFilter("Lunch", null)).toBe(true);
  });
  it("is now from 30 minutes before the start until the end", () => {
    expect(isNow(ev("a", "2026-12-02T17:29:00Z", "2026-12-02T18:00:00Z"), now)).toBe(true);
    expect(isNow(ev("a", "2026-12-02T17:31:00Z", "2026-12-02T18:00:00Z"), now)).toBe(false);
    expect(isNow(ev("a", "2026-12-02T16:00:00Z", "2026-12-02T17:00:00Z"), now)).toBe(true);
    expect(isNow(ev("a", "2026-12-02T15:00:00Z", "2026-12-02T16:00:00Z"), now)).toBe(false);
  });
  it("lists the next three filtered events, soonest first, not those over", () => {
    const events = [
      ev("past", "2026-12-01T17:00:00Z", "2026-12-01T18:00:00Z"),
      ev("d", "2026-12-20T17:00:00Z", "2026-12-20T18:00:00Z"),
      ev("lunch", "2026-12-03T11:00:00Z", "2026-12-03T12:00:00Z", "Lunch"),
      ev("b", "2026-12-09T17:00:00Z", "2026-12-09T18:00:00Z"),
      ev("a", "2026-12-02T17:15:00Z", "2026-12-02T18:00:00Z"),
      ev("c", "2026-12-16T17:00:00Z", "2026-12-16T18:00:00Z"),
    ];
    expect(upcomingEvents(events, now, "möte").map((e) => e.id)).toEqual(["a", "b", "c"]);
  });
  it("picks the filtered event closest to now for a start", () => {
    const events = [
      ev("lunch", "2026-12-02T17:00:00Z", "2026-12-02T18:00:00Z", "Lunch"),
      ev("early", "2026-12-02T16:00:00Z", "2026-12-02T18:00:00Z"),
      ev("soon", "2026-12-02T17:10:00Z", "2026-12-02T18:00:00Z"),
    ];
    expect(eventForNow(events, now, "möte")?.id).toBe("soon");
    expect(eventForNow(events, new Date("2026-12-02T20:00:00Z"), "möte")).toBeNull();
  });
  it("gives Förbered möte the Swedish date and time", () => {
    expect(stockholmDateTime("2026-12-02T17:00:00.000Z")).toEqual({ date: "2026-12-02", time: "18:00" });
    expect(stockholmDateTime("2026-07-01T16:30:00.000Z")).toEqual({ date: "2026-07-01", time: "18:30" });
  });
});

describe("matchAttendees", () => {
  const people = [
    { id: "p-anna", name: "Anna Berg", email: null, member_user_id: "u-anna" },
    { id: "p-erik", name: "Erik Lund", email: "erik@example.com" },
    { id: "p-sara1", name: "Sara Ek" },
    { id: "p-sara2", name: "Sara Ek" },
    { id: "p-olle", name: "Olle Ås" },
  ];
  const members = new Map([["u-anna", "anna@example.com"]]);
  it("matches by member or own e-mail, else exact unique full name; never a first name", () => {
    const res = matchAttendees(
      [
        { email: "anna@example.com", name: null, response: "accepted" },
        { email: "erik@example.com", name: "E", response: "needsAction" },
        { email: null, name: "Sara Ek", response: "accepted" },
        { email: null, name: "Olle", response: "accepted" },
        { email: "guest@other.org", name: "Gäst", response: "accepted" },
      ],
      people,
      members,
    );
    expect(res).toEqual({ expected: ["p-anna", "p-erik"], declined: [] });
  });
  it("keeps who declined apart", () => {
    const res = matchAttendees(
      [
        { email: "anna@example.com", name: null, response: "declined" },
        { email: null, name: "olle  ås", response: "tentative" },
      ],
      people,
      members,
    );
    expect(res).toEqual({ expected: ["p-olle"], declined: ["p-anna"] });
  });
});

describe("otherAttendees (0097: a video call's tab side, any calendar)", () => {
  const people = [
    { id: "p-anna", name: "Anna Berg", email: null, member_user_id: "u-anna" },
    { id: "p-erik", name: "Erik Lund", email: "erik@example.com" },
  ];
  const members = new Map([["u-anna", "anna@example.com"]]);
  const anna = { userId: "u-anna", email: "anna@example.com" };
  it("the starter left out: one other person in the people list, as a person id", () => {
    expect(
      otherAttendees(
        [
          { email: "anna@example.com", name: "Anna", response: "accepted" },
          { email: "erik@example.com", name: "E", response: "needsAction" },
        ],
        people,
        members,
        anna,
      ),
    ).toEqual({ others: 1, sole: "p-erik" });
  });
  it("an outside guest is only counted: never a name or address", () => {
    expect(otherAttendees([{ email: "kund@other.org", name: "Karin Kund", response: "accepted" }], [], new Map(), { userId: "u-x", email: "x@example.com" })).toEqual({ others: 1 });
  });
  it("the starter on their own calendar by Google's self flag, else by address (any case)", () => {
    // `self` with another address than the account's (an alias): still the starter.
    expect(otherAttendees([{ email: "alias@example.com", name: "Ada", response: "accepted", self: true }, { email: "erik@example.com", name: null, response: null }], people, members, { userId: "u-ada", email: "ada@example.com" })).toEqual({ others: 1, sole: "p-erik" });
    expect(otherAttendees([{ email: "x@example.com", name: "X", response: "accepted" }, { email: "erik@example.com", name: null, response: null }], people, members, { userId: "u-x", email: "X@example.com" })).toEqual({ others: 1, sole: "p-erik" });
  });
  it("declined guests don't count; two others is no sole; the starter matched as a person; one per person", () => {
    expect(
      otherAttendees(
        [
          { email: "erik@example.com", name: null, response: "accepted" },
          { email: "gast@other.org", name: "Gäst", response: "tentative" },
          { email: "nej@other.org", name: "Nej", response: "declined" },
        ],
        people,
        members,
        anna,
      ),
    ).toEqual({ others: 2 });
    expect(otherAttendees([{ email: null, name: "Anna Berg", response: "accepted" }, { email: "erik@example.com", name: null, response: null }], people, members, anna)).toEqual({ others: 1, sole: "p-erik" });
    expect(otherAttendees([{ email: "erik@example.com", name: null, response: null }, { email: null, name: "Erik Lund", response: null }], people, members, anna)).toEqual({ others: 1, sole: "p-erik" });
    expect(otherAttendees([], people, members, anna)).toEqual({ others: 0 });
  });
});

describe("parseEvent: a video meeting link (0097)", () => {
  const raw = { id: "e", summary: "Möte", start: { dateTime: "2026-12-04T10:00:00Z" }, end: { dateTime: "2026-12-04T11:00:00Z" } };
  it("only the entry point's type, set only when there is a video one", () => {
    expect(parseEvent({ ...raw, conferenceData: { entryPoints: [{ entryPointType: "phone" }, { entryPointType: "video" }] } })?.conference).toBe(true);
    expect(parseEvent({ ...raw, conferenceData: { entryPoints: [{ entryPointType: "phone" }] } })).not.toHaveProperty("conference");
    expect(parseEvent(raw)).not.toHaveProperty("conference");
  });
});

describe("parseMeetingEvent", () => {
  it("reads the stored form defensively", () => {
    expect(parseMeetingEvent({ title: "Möte\n1", expected: ["a", 3], declined: "x" })).toEqual({ title: "Möte 1", expected: ["a"], declined: [] });
    expect(parseMeetingEvent(null)).toBeNull();
  });
});

describe("which calendars a förening may use", () => {
  it("only shared calendars, never a primary one or an e-mail address", async () => {
    const { isOrgCalendarId, orgCalendarChoices } = await import("./events");
    expect(isOrgCalendarId("c_abc123@group.calendar.google.com")).toBe(true);
    expect(isOrgCalendarId("primary")).toBe(false);
    expect(isOrgCalendarId("anna@example.com")).toBe(false);
    expect(isOrgCalendarId("sv.swedish#holiday@group.v.calendar.google.com")).toBe(false);
    expect(isOrgCalendarId("x@group.calendar.google.com.evil.com")).toBe(false);
    expect(
      orgCalendarChoices([
        { id: "anna@example.com", name: "Anna", primary: true },
        { id: "erik@example.com", name: "Erik", primary: false },
        { id: "c_1@group.calendar.google.com", name: "Föreningen", primary: false },
      ]).map((c) => c.id),
    ).toEqual(["c_1@group.calendar.google.com"]);
  });
});

describe("unmatchedGuests (0067)", () => {
  it("guests the people list doesn't know: by address or exact full name, not declined, once", () => {
    const people = [
      { id: "a", name: "Anna Berg", email: "anna@exempel.se" },
      { id: "k", name: "Karin Sjö", member_user_id: "u-k" },
    ];
    const guests = unmatchedGuests(
      [
        { email: "anna@exempel.se", name: null, response: "accepted" },
        { email: "karin.konto@exempel.se", name: null, response: null },
        { email: "kalle@gast.se", name: "Karin Sjö", response: null },
        { email: "oskar@gast.se", name: "Oskar Ek", response: "needsAction" },
        { email: "oskar@gast.se", name: "Oskar", response: "accepted" },
        { email: "nej@gast.se", name: "Nej", response: "declined" },
        { email: null, name: "Utan adress", response: null },
      ],
      people,
      new Map([["u-k", "karin.konto@exempel.se"]]),
    );
    expect(guests).toEqual([{ email: "oskar@gast.se", name: "Oskar Ek", response: "needsAction" }]);
  });
});

describe("parseEvent: self flags (0086)", () => {
  it("keeps Google's organizer.self and attendee.self only when true", () => {
    const e = parseEvent({
      id: "e1",
      summary: "Avstämning",
      start: { dateTime: "2026-12-01T15:30:00Z" },
      end: { dateTime: "2026-12-01T16:30:00Z" },
      organizer: { email: "viktor@kund.example", self: false },
      attendees: [
        { email: "viktor@kund.example", responseStatus: "accepted" },
        { email: "me@byran.example", responseStatus: "accepted", self: true },
      ],
    });
    expect(e?.organizerSelf).toBeUndefined();
    expect(e?.attendees.map((a) => a.self ?? false)).toEqual([false, true]);
  });
});
