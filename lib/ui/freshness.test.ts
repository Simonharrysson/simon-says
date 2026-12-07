import { beforeEach, describe, expect, it } from "vitest";
import { isStale, noteRefresh, renderedLocally, resetClock, STALE_MS } from "./freshness";

describe("freshness", () => {
  beforeEach(() => resetClock());

  it("a fresh render is not stale; one older than STALE_MS is", () => {
    const now = 1_000_000;
    expect(isStale(renderedLocally(now - 200, now), now, 0)).toBe(false);
    expect(isStale(now - STALE_MS - 2_000, now, 0)).toBe(true);
  });

  it("a write after the render makes it stale (prefetch, then a write, then the click)", () => {
    const t = 1_000_000;
    // Page load: rendered at t (server), shown 300 ms later.
    renderedLocally(t, t + 300);
    // A prefetch rendered at t+1000, a task ticked at t+5000, shown at t+8000.
    const local = renderedLocally(t + 1_000, t + 8_000);
    expect(isStale(local, t + 8_000, t + 5_000)).toBe(true);
    expect(isStale(local, t + 8_000, 0)).toBe(false);
  });

  it("reads server times on this tab's clock, whatever the skew", () => {
    const skew = 3_600_000; // the server's clock an hour behind
    const t = 5_000_000;
    renderedLocally(t - skew, t + 250);
    // Rendered (server clock) 40 s before it shows: stale, though the raw difference is an hour.
    const local = renderedLocally(t + 10_000 - skew, t + 50_000);
    expect(isStale(local, t + 50_000, 0)).toBe(true);
    // Rendered 10 s before it shows: fresh.
    const fresh = renderedLocally(t + 40_000 - skew, t + 50_000);
    expect(isStale(fresh, t + 50_000, 0)).toBe(false);
  });

  it("the refresh a write asked for is not refreshed again (no burst within the clock slack)", () => {
    const t = 1_000_000;
    renderedLocally(t, t + 300);
    // A write lands at t+5000; the page shown then is refreshed once.
    expect(isStale(renderedLocally(t + 1_000, t + 5_100), t + 5_100, t + 5_000)).toBe(true);
    noteRefresh(t + 5_100);
    // The refresh's render (server time just before the write's note, inside the slack) is fresh.
    expect(isStale(renderedLocally(t + 4_900, t + 5_300), t + 5_300, t + 5_000)).toBe(false);
    // A later write still counts against a copy kept since.
    expect(isStale(renderedLocally(t + 4_900, t + 9_000), t + 9_000, t + 8_000)).toBe(true);
  });

  it("a render just made for this tab (a component's own refresh after its save) is never refreshed again", () => {
    const t = 1_000_000;
    renderedLocally(t, t + 300);
    // A save answered at t+5000, then the component's router.refresh(): rendered t+5100, shown t+5300.
    expect(isStale(renderedLocally(t + 5_100, t + 5_300), t + 5_300, t + 5_000)).toBe(false);
    // Even with the save's note landing just after the render.
    expect(isStale(renderedLocally(t + 5_100, t + 5_400), t + 5_400, t + 5_250)).toBe(false);
  });
});
