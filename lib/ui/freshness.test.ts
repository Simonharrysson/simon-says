import { beforeEach, describe, expect, it, vi } from "vitest";
import { cacheClears, isRevalidating, judge, MIN_GAP_MS, noteScheduled, noteShown, refreshLanded, resetFreshness, STALE_MS, startRefresh } from "./freshness";

// Server and tab clocks agree unless a test says otherwise. t = the tab's clock.
const T = 1_000_000;

describe("freshness", () => {
  beforeEach(() => resetFreshness());

  it("the page load's render is fresh, even after a slow hydration", () => {
    // Rendered at T, the response arrived at T+300, hydrated 4 s later.
    expect(judge(T, T + 4_300, 0, T + 300)).toBe("fresh");
  });

  it("a slow hydration never hides this tab's own write (offset seeded from the response, not hydration)", () => {
    // Page load: rendered T, arrived T+300, hydrated T+4300. A prefetch rendered T+5000, a task
    // ticked T+6000, the prefetched copy shown T+7500: refreshed.
    expect(judge(T, T + 4_300, 0, T + 300)).toBe("fresh");
    expect(judge(T + 5_000, T + 7_500, T + 6_000)).toBe("refresh");
  });

  it("a copy older than STALE_MS is refreshed; a younger one is not", () => {
    judge(T, T + 200, 0, T + 200);
    expect(judge(T + 10_000, T + 20_000, 0)).toBe("fresh");
    expect(judge(T + 10_000, T + 10_000 + STALE_MS + 1_000, 0)).toBe("refresh-now");
  });

  it("one refresh answers every write before it; its own render never starts another", () => {
    judge(T, T + 200, 0, T + 200);
    const now = T + 9_000;
    expect(judge(T + 1_000, now, T + 8_000)).toBe("refresh");
    expect(startRefresh(now)).toBeGreaterThan(0);
    // The refresh's render, rendered just after the write's note.
    expect(judge(now + 100, now + 300, T + 8_000)).toBe("fresh");
    // Another kept copy later, no new write: fresh. A new write: refreshed again.
    expect(judge(now + 100, now + 5_000, T + 8_000)).toBe("fresh");
    expect(judge(now + 100, now + 5_000, now + 4_000)).toBe("refresh");
  });

  it("a render just made for this tab (a component's own refresh after a save) is fresh", () => {
    judge(T, T + 200, 0, T + 200);
    expect(judge(T + 5_100, T + 5_300, T + 5_000)).toBe("fresh");
  });

  it("a +30 s jump of the computer's clock heals at the next refresh: no loop", () => {
    judge(T, T + 200, 0, T + 200);
    const jump = STALE_MS + 1_000;
    // Every copy now looks over 30 s old: one refresh.
    const now = T + 5_000 + jump;
    expect(judge(T + 4_000, now, 0)).toBe("refresh-now");
    expect(startRefresh(now)).toBeGreaterThan(0);
    // Its render re-seeds the clock: fresh, and later renders are judged on the new clock.
    expect(judge(T + 5_100, now + 200, 0)).toBe("fresh");
    expect(judge(T + 6_000, now + 1_200, 0)).toBe("fresh");
    expect(judge(T + 6_000, now + MIN_GAP_MS + 5_000, 0)).toBe("fresh");
  });

  it("the age rule rests MIN_GAP_MS after a refresh", () => {
    judge(T, T + 200, 0, T + 200);
    const now = T + 60_000;
    expect(startRefresh(now)).toBeGreaterThan(0);
    judge(T + 59_900, now + 100, 0); // the answer
    expect(judge(T, now + 2_000, 0)).toBe("fresh");
    expect(judge(T, now + MIN_GAP_MS + 1, 0)).toBe("refresh-now");
  });

  it("two refresh requests at once are one; the flag shows until it lands", () => {
    const token = startRefresh(T);
    expect(token).toBeGreaterThan(0);
    expect(startRefresh(T + 300)).toBe(0);
    expect(isRevalidating()).toBe(true);
    expect(cacheClears()).toBe(1);
    refreshLanded(token);
    expect(isRevalidating()).toBe(false);
  });

  it("an older refresh landing never ends a later one", () => {
    const first = startRefresh(T);
    const second = startRefresh(T + 5_000);
    refreshLanded(first);
    expect(isRevalidating()).toBe(true);
    refreshLanded(second);
    expect(isRevalidating()).toBe(false);
  });

  it("a new render of the URL showing counts as a cache clear (any router.refresh())", () => {
    noteShown("/hem", "a");
    noteShown("/installningar", "b");
    expect(cacheClears()).toBe(0);
    noteShown("/installningar", "c");
    expect(cacheClears()).toBe(1);
    noteShown("/installningar", "c");
    expect(cacheClears()).toBe(1);
    // Our own refresh counts once: at its start, not again when its render shows.
    startRefresh(T);
    expect(cacheClears()).toBe(2);
    noteShown("/installningar", "d");
    expect(cacheClears()).toBe(2);
  });

  it("an old copy is refreshed at once, also when this tab wrote since (no settle wait)", () => {
    judge(T, T + 200, 0, T + 200);
    expect(judge(T + 1_000, T + 1_000 + STALE_MS + 1_000, T + 5_000)).toBe("refresh-now");
    // A young copy made before the write waits to settle.
    expect(judge(T + 20_000, T + 22_500, T + 21_000)).toBe("refresh");
  });

  it("a copy rendered just before a write is refreshed, however young", () => {
    judge(T, T + 300, 0, T + 300);
    // Prefetched at T+1000, a write noted at T+2000, shown at T+2200 (1.2 s old).
    expect(judge(T + 1_000, T + 2_200, T + 2_000)).toBe("refresh");
  });

  it("a refresh that never lands is given up", () => {
    vi.useFakeTimers();
    try {
      expect(startRefresh(T)).toBeGreaterThan(0);
      expect(isRevalidating()).toBe(true);
      vi.advanceTimersByTime(20_000);
      expect(isRevalidating()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a refresh waiting for its copy to settle already counts as revalidating, until it starts or is dropped", () => {
    expect(isRevalidating()).toBe(false);
    noteScheduled(true);
    expect(isRevalidating()).toBe(true);
    noteScheduled(false);
    expect(isRevalidating()).toBe(false);
    noteScheduled(true);
    const token = startRefresh(T);
    expect(isRevalidating()).toBe(true);
    refreshLanded(token);
    // Started: no longer waiting; landed: nothing pending.
    expect(isRevalidating()).toBe(false);
  });
});
