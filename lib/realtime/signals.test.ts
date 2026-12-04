import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coalesce, fallbackMs, liveTopic, meetingTopic, signalKind } from "./signals";

describe("topics", () => {
  it("match the shapes the database policy accepts", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(meetingTopic(id)).toBe(`meeting:${id}`);
    expect(liveTopic(id)).toBe(`meeting-live:${id}`);
  });
});

describe("signalKind", () => {
  it("accepts the known kinds only", () => {
    expect(signalKind({ kind: "notes" })).toBe("notes");
    expect(signalKind({ kind: "corrections" })).toBe("corrections");
    expect(signalKind({ kind: "rows", data: [1] })).toBeNull();
    expect(signalKind({ kind: 3 })).toBeNull();
    expect(signalKind(null)).toBeNull();
    expect(signalKind("notes")).toBeNull();
  });
});

describe("fallbackMs", () => {
  it("is slow while connected and the old pace while not", () => {
    expect(fallbackMs(true, 8000)).toBe(60_000);
    expect(fallbackMs(false, 8000)).toBe(8000);
    expect(fallbackMs(true, 4000, 30_000)).toBe(30_000);
    // Never faster than the offline pace.
    expect(fallbackMs(true, 90_000)).toBe(90_000);
  });
});

describe("coalesce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs once for a burst, after it settles", () => {
    const fn = vi.fn();
    const c = coalesce(fn, { wait: 150, maxWait: 1000 });
    c.trigger();
    vi.advanceTimersByTime(100);
    c.trigger();
    vi.advanceTimersByTime(100);
    c.trigger();
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("never waits longer than maxWait under a steady stream", () => {
    const fn = vi.fn();
    const c = coalesce(fn, { wait: 150, maxWait: 500 });
    for (let i = 0; i < 10; i++) {
      c.trigger();
      vi.advanceTimersByTime(100);
    }
    expect(fn.mock.calls.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps minGap between runs", () => {
    const fn = vi.fn();
    const c = coalesce(fn, { wait: 0, maxWait: 0, minGap: 5000 });
    c.trigger();
    vi.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
    c.trigger();
    vi.advanceTimersByTime(4000);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("cancel drops a pending run", () => {
    const fn = vi.fn();
    const c = coalesce(fn);
    c.trigger();
    c.cancel();
    vi.advanceTimersByTime(5000);
    expect(fn).not.toHaveBeenCalled();
  });
});
