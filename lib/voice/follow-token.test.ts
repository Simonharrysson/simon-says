import { describe, expect, it, vi } from "vitest";
import { askFollowToken, followTokens, TOKEN_MAX_AGE_MS, type FollowAnswer } from "./follow-token";

const grant = (n: number): FollowAnswer => ({ grant: { token: `t${n}`, wsUrl: "wss://el.test/realtime" } });

describe("followTokens", () => {
  it("asks once ahead, however often it is told to, and the recording takes that one", async () => {
    let n = 0;
    const ask = vi.fn(async () => grant(++n));
    const tokens = followTokens(ask);
    tokens.prefetch();
    tokens.prefetch();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(await tokens.take()).toEqual({ token: "t1", wsUrl: "wss://el.test/realtime" });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("asked for at a recording's start but never taken (the mic refused): the next recording gets it", async () => {
    let n = 0;
    const ask = vi.fn(async () => grant(++n));
    const tokens = followTokens(ask);
    tokens.prefetch(); // the recording that never opened its mic
    tokens.prefetch(); // the next one
    expect((await tokens.take())?.token).toBe("t1");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("a token is used once: the next recording asks for a new one", async () => {
    let n = 0;
    const tokens = followTokens(async () => grant(++n));
    tokens.prefetch();
    expect((await tokens.take())?.token).toBe("t1");
    expect((await tokens.take())?.token).toBe("t2");
  });

  it("without asking ahead, take asks now", async () => {
    const ask = vi.fn(async () => grant(1));
    expect((await followTokens(ask).take())?.token).toBe("t1");
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("a token asked for too long ago is asked for again", async () => {
    let t = 0;
    let n = 0;
    const ask = vi.fn(async () => grant(++n));
    const tokens = followTokens(ask, () => t);
    tokens.prefetch();
    t = TOKEN_MAX_AGE_MS + 1;
    tokens.prefetch();
    expect(ask).toHaveBeenCalledTimes(2);
    t += TOKEN_MAX_AGE_MS + 1;
    expect((await tokens.take())?.token).toBe("t3");
  });

  it("a refusal (rate, off) is final: never asked again for that recording", async () => {
    const ask = vi.fn(async (): Promise<FollowAnswer> => ({ refused: true }));
    const tokens = followTokens(ask);
    tokens.prefetch();
    expect(await tokens.take()).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("no answer ahead (offline then): asked once more when the recording starts", async () => {
    const ask = vi.fn<() => Promise<FollowAnswer>>().mockResolvedValueOnce({ network: true }).mockResolvedValueOnce(grant(2));
    const tokens = followTokens(ask);
    tokens.prefetch();
    expect((await tokens.take())?.token).toBe("t2");
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

describe("askFollowToken", () => {
  it("offline: no answer (asked once more at the start); timed out: a refusal (it may have been booked)", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    f.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await askFollowToken()).toEqual({ network: true });
    f.mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    expect(await askFollowToken()).toEqual({ refused: true });
    f.mockRestore();
  });
});
