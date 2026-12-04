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

const { meetingEventForStart } = await import("./load");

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
