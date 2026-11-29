import { beforeEach, describe, expect, it, vi } from "vitest";

// Kom igång's "Klart! Vi ser 3 möten den närmaste veckan.": upcomingWeekCount counts the next seven
// days' timed meetings in the calendar Simon Says uses for the user: a förening's chosen shared one
// (through its filter; never their primary), a Företag's own primary. Null (never 0) when there is
// no such calendar or it can't be read.

const g = vi.hoisted(() => ({ asked: [] as string[], events: [] as unknown[], fail: false }));
vi.mock("@/lib/google/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/client")>()),
  getCalendarGoogleAuth: async () => ({ getAccessToken: async () => ({ token: "t" }) }),
}));
vi.mock("./api", () => ({
  calendarApi: () => ({
    listEvents: async (calendarId: string) => {
      g.asked.push(calendarId);
      if (g.fail) throw new Error("calendar: 500");
      return g.events;
    },
  }),
}));

const { upcomingWeekCount } = await import("./load");
const NOW = new Date("2026-11-30T09:00:00Z");
const ev = (title: string, startH: number, endH = startH + 1) => ({ id: title, title, start: new Date(NOW.getTime() + startH * 3600_000).toISOString(), end: new Date(NOW.getTime() + endH * 3600_000).toISOString(), attendees: [] });
const SHARED = { calendar_id: "abc@group.calendar.google.com", calendar_filter: null };

beforeEach(() => {
  g.asked = [];
  g.events = [];
  g.fail = false;
});

describe("upcomingWeekCount", () => {
  it("a Företag: their own primary calendar, the next seven days only (ended and later ones not counted)", async () => {
    g.events = [ev("Kundmöte", 2), ev("Fika", 30), ev("Slut", -2, -1), ev("Om tre veckor", 20 * 24)];
    expect(await upcomingWeekCount("u1", "primary", NOW)).toBe(2);
    expect(g.asked).toEqual(["primary"]);
  });

  it("a förening: its chosen shared calendar, through its filter", async () => {
    g.events = [ev("Styrelsemöte", 2), ev("Fika", 30)];
    expect(await upcomingWeekCount("u1", { org: { ...SHARED, calendar_filter: "möte" } }, NOW)).toBe(1);
    expect(g.asked).toEqual(["abc@group.calendar.google.com"]);
  });

  it("a förening without a chosen calendar: no count, and never the person's primary calendar", async () => {
    expect(await upcomingWeekCount("u1", { org: { calendar_id: null } }, NOW)).toBeNull();
    expect(await upcomingWeekCount("u1", { org: { calendar_id: "anna@ekdala.test" } }, NOW)).toBeNull();
    expect(g.asked).toEqual([]);
  });

  it("an empty week is 0; an unreadable calendar is null (never 'empty')", async () => {
    expect(await upcomingWeekCount("u1", { org: SHARED }, NOW)).toBe(0);
    g.fail = true;
    expect(await upcomingWeekCount("u1", { org: SHARED }, NOW)).toBeNull();
  });
});
