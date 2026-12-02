import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "@/lib/calendar/events";
import { hintsForTier, inviteFor, inviteHint } from "./calendar-pick";

// Which calendar invite a meeting was (0086). Fictional people and companies.

const ev = (
  id: string,
  start: string,
  end: string,
  guests: { email: string; name?: string; response?: string; self?: true }[] = [{ email: "viktor@kund.example", name: "Viktor Ek" }],
  mine: boolean = true,
): CalendarEvent => ({
  id,
  title: `Avstämning ${id}`,
  start: `2026-12-01T${start}:00Z`,
  end: `2026-12-01T${end}:00Z`,
  attendees: guests.map((g) => ({ email: g.email, name: g.name ?? null, response: g.response ?? "accepted", ...(g.self ? { self: true as const } : {}) })),
  ...(mine ? { organizerSelf: true as const } : {}),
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

describe("only the user's own or accepted invites", () => {
  const meeting = { started_at: "2026-12-01T15:30:00Z", ended_at: "2026-12-01T16:30:00Z" };
  const outsider = (response: string) => ev("x", "15:30", "16:30", [{ email: "viktor@kund.example", name: "Viktor Ek" }, { email: "me@byran.example", response, self: true }], false);

  it("an outsider's invite counts only once the user accepted it", () => {
    expect(inviteFor(meeting, [outsider("needsAction")])).toBeNull();
    expect(inviteFor(meeting, [outsider("tentative")])).toBeNull();
    expect(inviteFor(meeting, [outsider("declined")])).toBeNull();
    expect(inviteFor(meeting, [outsider("accepted")])?.id).toBe("x");
  });

  it("an event the user organised counts; one with no self flag at all never does", () => {
    expect(inviteFor(meeting, [ev("o", "15:30", "16:30")])?.id).toBe("o");
    expect(inviteFor(meeting, [ev("n", "15:30", "16:30", undefined, false)])).toBeNull();
  });

  it("the invite's title and names reach only a person's own briefs, never shared ones", () => {
    const hints = new Map([["m1", "Kalender: Avstämning · gäster: Viktor Ek"]]);
    expect(hintsForTier("user:00000000-0000-4000-8000-000000000001", hints).size).toBe(1);
    expect(hintsForTier("alla", hints).size).toBe(0);
    expect(hintsForTier("admins", hints).size).toBe(0);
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
