import { describe, expect, it } from "vitest";
import { endedSummaryHint } from "./ended";
import sv from "@/lib/i18n/messages/sv/privat.json";
import en from "@/lib/i18n/messages/en/privat.json";

const now = Date.parse("2026-11-30T12:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

describe("Privat ended screen: what to say about the summary", () => {
  it("a sent summary event wins, however long ago", () => {
    expect(endedSummaryHint([{ detail: { state: "sending" } }, { detail: { state: "sent" } }], ago(600), now)).toBe("sent");
    expect(endedSummaryHint([{ detail: { state: "sent" } }], ago(0), now)).toBe("sent");
  });
  it("just ended, nothing sent yet: on its way", () => {
    expect(endedSummaryHint([], ago(1), now)).toBe("soon");
    expect(endedSummaryHint([{ detail: { state: "sending" } }], ago(4), now)).toBe("soon");
    expect(endedSummaryHint([], null, now)).toBe("soon");
  });
  it("ended over 5 minutes ago without one: promises nothing", () => {
    expect(endedSummaryHint([], ago(6), now)).toBe("late");
    expect(endedSummaryHint([{ detail: { state: "test" } }], ago(600), now)).toBe("late");
  });
  it("sv and en have words for every state, and say anteckningar, never minutes", () => {
    for (const m of [sv, en] as const) {
      for (const k of ["endedDoneSent", "endedDoneLate"] as const) expect(m.live[k]).toContain("{duration}");
    }
    expect(sv.live.endedDoneSent).toContain("har skickats");
    expect(sv.live.endedDoneLate).not.toContain("om ungefär en minut");
    expect(en.live.endedDoneLate).not.toContain("in about a minute");
  });
});
