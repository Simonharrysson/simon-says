import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { readLimited } = await import("./enrol");

// Röster's enrolment limits (security review of #88): the body is never buffered past the limit.

describe("readLimited: the enrolment body is cut off while streaming", () => {
  const stream = (chunks: number[], pulled: { n: number }) =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        const next = chunks.shift();
        if (next === undefined) return c.close();
        pulled.n++;
        c.enqueue(new Uint8Array(next));
      },
    });
  it("returns the bytes up to the limit", async () => {
    const pulled = { n: 0 };
    expect((await readLimited(stream([400, 400], pulled), 1000))?.byteLength).toBe(800);
  });
  it("stops reading past the limit and never pulls the rest", async () => {
    const pulled = { n: 0 };
    expect(await readLimited(stream([600, 600, 600, 600, 600], pulled), 1000)).toBeNull();
    expect(pulled.n).toBeLessThanOrEqual(3);
  });
  it("an empty body is empty", async () => {
    expect((await readLimited(null, 10))?.byteLength).toBe(0);
  });
});
