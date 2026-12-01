import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "@/lib/calendar/events";
import { inviteFor, inviteHint } from "./calendar-pick";

// Which calendar invite a meeting was (0086). Fictional people and companies.

const ev = (id: string, start: string, end: string, guests: { email: string; name?: string; response?: string }[] = [{ email: "viktor@kund.example", name: "Viktor Ek" }]): CalendarEvent => ({
  id,
  title: `Avstämning ${id}`,
  start: `2026-12-01T${start}:00Z`,
  end: `2026-12-01T${end}:00Z`,
  attendees: guests.map((g) => ({ email: g.email, name: g.name ?? null, response: g.response ?? "accepted" })),
});

describe("inviteFor", () => {
  const meeting = { started_at: "2026-12-01T15:30:00Z", ended_at: "2026-12-01T16:30:00Z" };

  it("the invite that overlaps the meeting most", () => {
    expect(inviteFor(meeting, [ev("a", "14:00", "15:40"), ev("b", "15:30", "16:30"), ev("c", "16:20", "17:00")])?.id).toBe("b");
  });

  it("none for a short overlap, an invite without guests, or only declined guests", () => {
    expect(inviteFor(meeting, [ev("a", "16:25", "17:00")])).toBeNull();
    expect(inviteFor(meeting, [ev("b", "15:30", "16:30", [])])).toBeNull();
    expect(inviteFor(meeting, [ev("c", "15:30", "16:30", [{ email: "x@kund.example", response: "declined" }])])).toBeNull();
  });
});

describe("inviteHint", () => {
  it("title and guests' names, never addresses, never the org's own people", () => {
    const e = ev("b", "15:30", "16:30", [
      { email: "viktor@kund.example", name: "Viktor Ek" },
      { email: "anna@byran.example", name: "Anna Berg" },
    ]);
    const hint = inviteHint(e, ["anna@byran.example"]);
    expect(hint).toBe("Kalender: Avstämning b · gäster: Viktor Ek");
    expect(hint).not.toMatch(/@/);
  });
});
