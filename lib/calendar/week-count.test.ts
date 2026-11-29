import { beforeEach, describe, expect, it, vi } from "vitest";

// Kom igång's "Klart! Vi ser 3 möten den närmaste veckan.": upcomingWeekCount counts the next seven
// days' timed meetings in the calendar Simon Says reads for the user (the förening's shared one with
// its filter, else their primary), and is null (never 0) when the calendar can't be read.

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

beforeEach(() => {
  g.asked = [];
  g.events = [];
  g.fail = false;
});

describe("upcomingWeekCount", () => {
  it("counts the user's own primary calendar when the förening has none chosen (one that already ended is not counted)", async () => {
    g.events = [ev("Styrelsemöte", 2), ev("Fika", 30), ev("Slut", -2, -1)];
    expect(await upcomingWeekCount("u1", null, NOW)).toBe(2);
    expect(g.asked).toEqual(["primary"]);
  });

  it("the förening's shared calendar, through its filter", async () => {
    g.events = [ev("Styrelsemöte", 2), ev("Fika", 30)];
    expect(await upcomingWeekCount("u1", { calendar_id: "abc@group.calendar.google.com", calendar_filter: "möte" }, NOW)).toBe(1);
    expect(g.asked).toEqual(["abc@group.calendar.google.com"]);
  });

  it("an empty week is 0; an unreadable calendar is null (never 'empty')", async () => {
    expect(await upcomingWeekCount("u1", null, NOW)).toBe(0);
    g.fail = true;
    expect(await upcomingWeekCount("u1", null, NOW)).toBeNull();
  });
});
