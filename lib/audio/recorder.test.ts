import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHUNK_ID_HEADER,
  DURATION_HEADER,
  MAX_QUEUE,
  MeetingRecorder,
  RATE_WAIT_MS,
  UPLOAD_BACKOFF_MS,
  type RecorderLike,
} from "./recorder";

// The meeting's audio recorder: 30 s standalone chunks, pause stops recording, uploads retry with
// backoff and are then dropped, nothing ever throws into the live path.

class FakeRecorder implements RecorderLike {
  state: RecorderLike["state"] = "inactive";
  ondataavailable: RecorderLike["ondataavailable"] = null;
  onstop: RecorderLike["onstop"] = null;
  onerror: RecorderLike["onerror"] = null;
  constructor(readonly stream: MediaStream, readonly n: number) {}
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    // As MediaRecorder: the last data, then stop, asynchronously. Each file has its own header.
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob([`webm-${this.n}`]) });
      this.onstop?.();
    });
  }
}

const streamA = { id: "a" } as unknown as MediaStream;
const streamB = { id: "b" } as unknown as MediaStream;

function setup(fetchImpl?: (url: string, init: RequestInit) => Promise<Response>) {
  const recorders: FakeRecorder[] = [];
  const posts: { url: string; headers: Record<string, string>; body: Blob }[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    posts.push({ url, headers: init.headers as Record<string, string>, body: init.body as Blob });
    return fetchImpl ? fetchImpl(url, init) : new Response("{}", { status: 200 });
  });
  let ids = 0;
  const logs: string[] = [];
  const rec = new MeetingRecorder({
    meetingId: "m1",
    fetch: fetchFn as unknown as typeof fetch,
    createRecorder: (s) => {
      const r = new FakeRecorder(s, recorders.length);
      recorders.push(r);
      return r;
    },
    randomId: () => `chunk-${ids++}`,
    log: (m) => logs.push(m),
  });
  return { rec, recorders, posts, fetchFn, logs };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("MeetingRecorder chunking", () => {
  it("records nothing until it has both a stream and the go-ahead", async () => {
    const { rec, recorders } = setup();
    rec.setActive(true);
    expect(recorders).toHaveLength(0);
    rec.setStream(streamA);
    expect(recorders).toHaveLength(1);
    expect(recorders[0].state).toBe("recording");
  });

  it("rotates every 30 s into standalone files and uploads each one", async () => {
    const { rec, recorders, posts } = setup();
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000);
    // The next recorder starts before the old one stops: a new file, a new header.
    expect(recorders).toHaveLength(2);
    expect(recorders[0].state).toBe("inactive");
    expect(recorders[1].state).toBe("recording");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(recorders).toHaveLength(3);
    expect(posts.map((p) => p.url)).toEqual(["/api/meetings/m1/audio", "/api/meetings/m1/audio"]);
    expect(posts.map((p) => p.headers[CHUNK_ID_HEADER])).toEqual(["chunk-0", "chunk-1"]);
    expect(posts[0].headers[DURATION_HEADER]).toBe("30000");
    expect(posts[0].headers["content-type"]).toBe("audio/webm");
    expect(await posts[1].body.text()).toBe("webm-1");
  });

  it("a new capture stream (mic recovered) ends the chunk and records on the new one", async () => {
    const { rec, recorders, posts } = setup();
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(5000);
    rec.setStream(streamB);
    await vi.advanceTimersByTimeAsync(0);
    expect(recorders).toHaveLength(2);
    expect(recorders[1].stream).toBe(streamB);
    expect(posts).toHaveLength(1);
    // The capture closes: that chunk ends too, and nothing records until a stream comes back.
    await vi.advanceTimersByTimeAsync(2000);
    rec.setStream(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recorders).toHaveLength(2);
  });

  it("does nothing at all in a browser that can't record WebM/Opus", async () => {
    const fetchFn = vi.fn();
    const rec = new MeetingRecorder({ meetingId: "m1", fetch: fetchFn as unknown as typeof fetch, createRecorder: null });
    expect(rec.supported).toBe(false);
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(120_000);
    await rec.finish(1000);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("MeetingRecorder pause", () => {
  it("Pausa ends the chunk at once and records nothing until Fortsätt", async () => {
    const { rec, recorders, posts } = setup();
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(10_000);
    rec.setActive(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(recorders[0].state).toBe("inactive");
    expect(posts).toHaveLength(1);
    expect(posts[0].headers[DURATION_HEADER]).toBe("10000");
    // A long pause: no recorder, no upload.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(recorders).toHaveLength(1);
    expect(posts).toHaveLength(1);
    rec.setActive(true);
    expect(recorders).toHaveLength(2);
    expect(recorders[1].state).toBe("recording");
    await vi.advanceTimersByTimeAsync(4000);
    await rec.finish(5000);
    expect(posts).toHaveLength(2);
    expect(posts[1].headers[DURATION_HEADER]).toBe("4000");
  });

  it("a pause right after a rotation leaves no empty file", async () => {
    const { rec, posts } = setup();
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000);
    rec.setActive(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(posts).toHaveLength(1);
  });
});

describe("MeetingRecorder upload failures", () => {
  it("retries with backoff, then drops the chunk and carries on", async () => {
    let fail = true;
    const { rec, posts, logs } = setup(async () => (fail ? new Response("", { status: 503 }) : new Response("{}", { status: 200 })));
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(posts).toHaveLength(1);
    for (const wait of UPLOAD_BACKOFF_MS) await vi.advanceTimersByTimeAsync(wait);
    // The first try and one per backoff step, then it is dropped.
    expect(posts.filter((p) => p.headers[CHUNK_ID_HEADER] === "chunk-0")).toHaveLength(UPLOAD_BACKOFF_MS.length + 1);
    expect(logs).toContain("audio: chunk dropped after retries");
    // Recording went on all along: the next chunks upload once the server is back.
    fail = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(posts.at(-1)?.headers[CHUNK_ID_HEADER]).not.toBe("chunk-0");
    expect(rec.pending).toBe(1); // only the chunk being recorded
  });

  it("a network error is retried too; a permanent refusal is dropped at once", async () => {
    let calls = 0;
    const { rec, posts } = setup(async () => {
      calls++;
      if (calls === 1) throw new TypeError("offline");
      return new Response("", { status: 403 });
    });
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(UPLOAD_BACKOFF_MS[0]);
    expect(posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(120_000);
    // 403 dropped chunk-0 for good; later chunks go on being tried.
    expect(posts.filter((p) => p.headers[CHUNK_ID_HEADER] === "chunk-0")).toHaveLength(2);
  });

  it("a retried chunk keeps its id, so the server gives it the same seq", async () => {
    let calls = 0;
    const { rec, posts } = setup(async () => (++calls === 1 ? new Response("", { status: 500 }) : new Response("{}", { status: 200 })));
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(UPLOAD_BACKOFF_MS[0]);
    expect(posts.map((p) => p.headers[CHUNK_ID_HEADER])).toEqual(["chunk-0", "chunk-0"]);
  });

  it("a 429 (rate limit) waits and tries again without using up its attempts", async () => {
    let calls = 0;
    const { rec, posts } = setup(async () => (++calls <= 8 ? new Response("", { status: 429 }) : new Response("{}", { status: 200 })));
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000);
    rec.setActive(false);
    for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(RATE_WAIT_MS);
    // More tries than the backoff allows, and the chunk still landed.
    const first = posts.filter((p) => p.headers[CHUNK_ID_HEADER] === "chunk-0");
    expect(first.length).toBe(9);
    expect(rec.pending).toBe(0);
  });

  it("keeps at most MAX_QUEUE chunks while the net is gone", async () => {
    const { rec, logs } = setup(async () => {
      throw new TypeError("offline");
    });
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(30_000 * (MAX_QUEUE + 5));
    expect(rec.pending).toBeLessThanOrEqual(MAX_QUEUE + 1);
    expect(logs.some((l) => l.includes("queue full") || l.includes("dropped"))).toBe(true);
  });

  it("finish() never takes longer than its bound, even with the server down", async () => {
    const { rec } = setup(async () => new Response("", { status: 503 }));
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(12_000);
    let done = false;
    void rec.finish(5000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(rec.pending).toBe(0);
  });

  it("finish() uploads the last chunk before it resolves", async () => {
    const { rec, posts } = setup();
    rec.setStream(streamA);
    rec.setActive(true);
    await vi.advanceTimersByTimeAsync(7000);
    await rec.finish(5000);
    expect(posts).toHaveLength(1);
    expect(posts[0].headers[DURATION_HEADER]).toBe("7000");
  });
});
