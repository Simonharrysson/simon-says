import { describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "./events";

// meetingEventForStart (the förening's calendar at start): the growth loop's guest list is exactly
// as before 0097, and the event's whole guest list goes along (never stored) for a call's tab side.

const event = vi.hoisted(() => ({ current: null as CalendarEvent | null }));
vi.mock("@/lib/google/client", () => ({
  CalendarAccessMissingError: class extends Error {},
  getCalendarGoogleAuth: async () => ({ getAccessToken: async () => ({ token: "t" }) }),
  hasCalendarAccess: async () => true,
}));
vi.mock("./api", () => ({
  calendarApi: () => ({
    getEvent: async () => event.current,
    listEvents: async () => (event.current ? [event.current] : []),
  }),
}));

const { attendeesForCall, meetingEventForStart, ownCallAttendees } = await import("./load");

describe("meetingEventForStart", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const people = [{ id: "p-bo", name: "Bo Berg", email: "bo@example.org", member_user_id: null }];
  const attendees = [
    // The starter has no people row: before 0097 they were listed as a calendar-only guest, and still are.
    { email: "ada@example.org", name: "Ada Andersson", response: "accepted" },
    { email: "bo@example.org", name: "Bo", response: "accepted" },
    { email: "gast@example.org", name: "Gunnel Gäst", response: "needsAction" },
  ];
  event.current = { id: "ev1", title: "Styrelsemöte", start: "2026-12-04T09:55:00Z", end: "2026-12-04T11:00:00Z", attendees };

  it("guests outside the people list: the same as before (the starter included when they have no people row)", async () => {
    const res = await meetingEventForStart({
      userId: "u-ada",
      org: { calendar_id: "abc@group.calendar.google.com", calendar_filter: null } as never,
      people,
      memberEmails: new Map([["u-ada", "ada@example.org"]]),
      now,
    });
    expect(res?.guests?.map((g) => g.email)).toEqual(["ada@example.org", "gast@example.org"]);
    expect(res?.expected).toEqual(["p-bo"]);
    expect(res?.attendees).toEqual(attendees);
  });
});

describe("a video call's guest list (0097)", () => {
  const at = new Date("2026-12-04T10:05:00Z");
  const guests = [{ email: "bo@example.org", name: "Bo", response: "accepted" }];
  const call = { start: "2026-12-04T10:00:00Z", end: "2026-12-04T11:00:00Z", attendees: guests, conference: true as const };

  it("an own-calendar event counts only with a video link and covering the call's start", () => {
    expect(ownCallAttendees(call, at)).toEqual(guests);
    expect(ownCallAttendees({ ...call, conference: undefined }, at)).toBeNull();
    // 30 minutes early ("Starta" is offered then) is not this call yet; after the end neither.
    expect(ownCallAttendees(call, new Date("2026-12-04T09:40:00Z"))).toBeNull();
    expect(ownCallAttendees(call, new Date("2026-12-04T11:01:00Z"))).toBeNull();
    expect(ownCallAttendees(null, at)).toBeNull();
  });

  it("a förening: only its shared calendar's event, never the starter's own calendar", async () => {
    let ownRead = false;
    const readOwn = async () => {
      ownRead = true;
      return call;
    };
    expect(await attendeesForCall({ ownCalendar: false, orgEvent: Promise.resolve(null), readOwn, at })).toBeNull();
    expect(await attendeesForCall({ ownCalendar: false, orgEvent: Promise.resolve({ attendees: guests }), readOwn, at })).toEqual(guests);
    expect(ownRead).toBe(false);
  });

  it("Privat and Företag: the confirmed event, else the own event now; a failure is null", async () => {
    expect(await attendeesForCall({ ownCalendar: true, orgEvent: Promise.resolve(null), confirmed: call, readOwn: async () => null, at })).toEqual(guests);
    expect(await attendeesForCall({ ownCalendar: true, orgEvent: Promise.resolve(null), readOwn: async () => call, at })).toEqual(guests);
    expect(await attendeesForCall({ ownCalendar: true, orgEvent: Promise.resolve(null), readOwn: async () => ({ ...call, conference: undefined }), at })).toBeNull();
    expect(await attendeesForCall({ ownCalendar: true, orgEvent: Promise.resolve(null), readOwn: async () => { throw new Error("google"); }, at })).toBeNull();
  });
});
