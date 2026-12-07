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

  it("with retry, renders a page skipped for its interval as soon as the interval ends", async () => {
    vi.useFakeTimers();
    const done: string[] = [];
    warmInIdle(["/hem"], (h) => done.push(h), { every: 30_000 });
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toEqual(["/hem"]);
    // A refresh 10 s later cleared the router's cache: asked again, too soon.
    await vi.advanceTimersByTimeAsync(10_000);
    const cancel = warmInIdle(["/hem"], (h) => done.push(h), { every: 30_000, retry: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toEqual(["/hem"]);
    // ...and once its 30 s are up, it is rendered ahead again.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(done).toEqual(["/hem", "/hem"]);
    cancel();
  });

  it("renders nothing ahead on a low-data connection", async () => {
    vi.useFakeTimers();
    const nav = globalThis.navigator as Navigator & { connection?: unknown };
    const had = Object.getOwnPropertyDescriptor(nav, "connection");
    Object.defineProperty(nav, "connection", { value: { saveData: true }, configurable: true });
    try {
      const done: string[] = [];
      warmInIdle(["/orgs/a"], (h) => done.push(h));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(done).toEqual([]);
      Object.defineProperty(nav, "connection", { value: { effectiveType: "slow-2g" }, configurable: true });
      warmInIdle(["/orgs/a"], (h) => done.push(h));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(done).toEqual([]);
    } finally {
      if (had) Object.defineProperty(nav, "connection", had);
      else delete (nav as { connection?: unknown }).connection;
    }
  });

  it("a skipped page is neither rendered ahead nor counted as done", async () => {
    vi.useFakeTimers();
    const done: string[] = [];
    warmInIdle(["/orgs/a", "/orgs/b"], (h) => done.push(h), { every: 300_000, skip: (h) => h === "/orgs/a" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toEqual(["/orgs/b"]);
    // On another page a moment later: rendered ahead then, not held back for 5 min.
    warmInIdle(["/orgs/a"], (h) => done.push(h), { every: 300_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toEqual(["/orgs/b", "/orgs/a"]);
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
