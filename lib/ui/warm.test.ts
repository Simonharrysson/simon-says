import { afterEach, describe, expect, it, vi } from "vitest";
import { claimWarm, resetWarm, warmInIdle } from "./warm";

afterEach(() => {
  resetWarm();
  vi.useRealTimers();
});

describe("claimWarm", () => {
  it("lets a page be rendered ahead once per interval", () => {
    expect(claimWarm("/hem", 1_000, 30_000)).toBe(true);
    expect(claimWarm("/hem", 20_000, 30_000)).toBe(false);
    expect(claimWarm("/privat", 20_000, 30_000)).toBe(true);
    expect(claimWarm("/hem", 31_001, 30_000)).toBe(true);
  });
});

describe("warmInIdle", () => {
  it("renders each page ahead after the delay, one per idle slot, never twice in an interval", async () => {
    vi.useFakeTimers();
    const done: string[] = [];
    warmInIdle(["/orgs/a", "/orgs/b", "/orgs/a"], (h) => done.push(h), { delay: 1_000, every: 60_000 });
    await vi.advanceTimersByTimeAsync(999);
    expect(done).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toEqual(["/orgs/a", "/orgs/b"]);
    warmInIdle(["/orgs/a"], (h) => done.push(h));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toEqual(["/orgs/a", "/orgs/b"]);
  });

  it("stops when cancelled", async () => {
    vi.useFakeTimers();
    const done: string[] = [];
    const cancel = warmInIdle(["/orgs/a"], (h) => done.push(h), { delay: 500 });
    cancel();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(done).toEqual([]);
  });
});
