import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEED_URL, MAX_FEED_BYTES, latestMacRelease, parseFeed, pickMacRelease, resetMacReleaseCache, safeDmgUrl } from "./desktop-download";

const BASE = "https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com/desktop/mac/";

// The shape electron-builder writes (fake hashes).
const FEED = `version: 0.2.0
files:
  - url: SimonSays-0.2.0-arm64.zip
    sha512: aaaa
    size: 116576089
  - url: SimonSays-0.2.0-x64.dmg
    sha512: bbbb
    size: 120533182
  - url: SimonSays-0.2.0-arm64.dmg
    sha512: cccc
    size: 120533182
path: SimonSays-0.2.0-arm64.zip
sha512: aaaa
releaseDate: '2026-12-07T00:04:10.627Z'
`;

describe("parseFeed", () => {
  it("reads the version and every file url", () => {
    expect(parseFeed(FEED)).toEqual({
      version: "0.2.0",
      urls: ["SimonSays-0.2.0-arm64.zip", "SimonSays-0.2.0-x64.dmg", "SimonSays-0.2.0-arm64.dmg"],
    });
  });

  it("handles quotes and CRLF", () => {
    expect(parseFeed("version: '1.0.0'\r\nfiles:\r\n  - url: \"SimonSays-1.0.0-arm64.dmg\"\r\n")).toEqual({
      version: "1.0.0",
      urls: ["SimonSays-1.0.0-arm64.dmg"],
    });
  });
});

describe("safeDmgUrl", () => {
  it("resolves a plain name against the feed folder", () => {
    expect(safeDmgUrl("SimonSays-0.1.0-arm64.dmg")).toBe(`${BASE}SimonSays-0.1.0-arm64.dmg`);
  });

  it("accepts the same file as an absolute URL", () => {
    expect(safeDmgUrl(`${BASE}SimonSays-0.1.0-arm64.dmg`)).toBe(`${BASE}SimonSays-0.1.0-arm64.dmg`);
  });

  it.each([
    ["another host", "https://evil.example/SimonSays-0.1.0-arm64.dmg"],
    ["a protocol-relative host", "//evil.example/SimonSays-0.1.0-arm64.dmg"],
    ["a look-alike host", "https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com.evil.example/desktop/mac/a.dmg"],
    ["another blob store", "https://other.public.blob.vercel-storage.com/desktop/mac/SimonSays-0.1.0-arm64.dmg"],
    ["plain http", "http://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com/desktop/mac/SimonSays-0.1.0-arm64.dmg"],
    ["credentials", "https://user@ubwygyhhzx7ekxo8.public.blob.vercel-storage.com/desktop/mac/SimonSays-0.1.0-arm64.dmg"],
    ["a climb out of the folder", "../SimonSays-0.1.0-arm64.dmg"],
    ["an encoded climb", "%2e%2e/%2e%2e/x/SimonSays-0.1.0-arm64.dmg"],
    ["another folder", "/desktop/win/SimonSays-0.1.0-arm64.dmg"],
    ["a subfolder", "old/SimonSays-0.1.0-arm64.dmg"],
    ["an encoded slash", "a%2Fb.dmg"],
    ["a query", "SimonSays-0.1.0-arm64.dmg?x=1"],
    ["an empty query", "SimonSays-0.1.0-arm64.dmg?"],
    ["an empty fragment", "SimonSays-0.1.0-arm64.dmg#"],
    ["a fragment", "SimonSays-0.1.0-arm64.dmg#x"],
    ["not a dmg", "SimonSays-0.1.0-arm64.zip"],
    ["javascript", "javascript:alert(1)//.dmg"],
    ["empty", ""],
  ])("refuses %s", (_why, entry) => {
    expect(safeDmgUrl(entry)).toBeNull();
  });
});

describe("pickMacRelease", () => {
  it("picks the arm64 dmg, not the first dmg", () => {
    expect(pickMacRelease(FEED)).toEqual({ version: "0.2.0", dmgUrl: `${BASE}SimonSays-0.2.0-arm64.dmg` });
  });

  it("is null without a dmg, without a version, or when the only dmg is elsewhere", () => {
    expect(pickMacRelease("version: 0.1.0\nfiles:\n  - url: SimonSays-0.1.0-arm64.zip\n")).toBeNull();
    expect(pickMacRelease("files:\n  - url: SimonSays-0.1.0-arm64.dmg\n")).toBeNull();
    expect(pickMacRelease("version: 0.1.0\nfiles:\n  - url: https://evil.example/SimonSays-0.1.0-arm64.dmg\n")).toBeNull();
    expect(pickMacRelease("")).toBeNull();
  });
});

describe("latestMacRelease", () => {
  beforeEach(() => resetMacReleaseCache());

  const ok = (body: string) => vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

  it("reads the feed and keeps a good answer for 5 minutes", async () => {
    const fetcher = ok(FEED);
    expect(await latestMacRelease(fetcher, 0)).toEqual({ version: "0.2.0", dmgUrl: `${BASE}SimonSays-0.2.0-arm64.dmg` });
    expect(fetcher).toHaveBeenCalledWith(FEED_URL, expect.objectContaining({ cache: "no-store", redirect: "error" }));
    await latestMacRelease(fetcher, 4 * 60 * 1000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await latestMacRelease(fetcher, 6 * 60 * 1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not keep a failure: the next visit tries again", async () => {
    const down = vi.fn(async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    expect(await latestMacRelease(down, 0)).toBeNull();
    const fetcher = ok(FEED);
    expect(await latestMacRelease(fetcher, 1000)).not.toBeNull();
  });

  it("offers the last good release while the feed is down or broken", async () => {
    await latestMacRelease(ok(FEED), 0);
    const thrown = vi.fn(async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect((await latestMacRelease(thrown, 10 * 60 * 1000))?.version).toBe("0.2.0");
    expect((await latestMacRelease(ok("version: 9\nfiles: []\n"), 20 * 60 * 1000))?.version).toBe("0.2.0");
  });

  it("while the feed is down, tries it again after 30 s, not on every visit", async () => {
    await latestMacRelease(ok(FEED), 0);
    const down = vi.fn(async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    const t = 10 * 60 * 1000;
    await latestMacRelease(down, t);
    await latestMacRelease(down, t + 10_000);
    expect(down).toHaveBeenCalledTimes(1);
    await latestMacRelease(down, t + 31_000);
    expect(down).toHaveBeenCalledTimes(2);
  });

  it("visits during one read share it", async () => {
    let release!: (r: Response) => void;
    const slow = vi.fn(() => new Promise<Response>((r) => (release = r))) as unknown as typeof fetch;
    const a = latestMacRelease(slow, 0);
    const b = latestMacRelease(slow, 0);
    release(new Response(FEED, { status: 200 }));
    expect((await a)?.version).toBe("0.2.0");
    expect((await b)?.version).toBe("0.2.0");
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it("refuses a feed bigger than 64 KB", async () => {
    const big = FEED + "#".repeat(MAX_FEED_BYTES);
    expect(await latestMacRelease(ok(big), 0)).toBeNull();
    resetMacReleaseCache();
    const declared = vi.fn(async () => new Response(FEED, { status: 200, headers: { "content-length": String(MAX_FEED_BYTES + 1) } })) as unknown as typeof fetch;
    expect(await latestMacRelease(declared, 0)).toBeNull();
  });

  it("is null when the feed cannot be read and nothing was read before", async () => {
    const thrown = vi.fn(async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect(await latestMacRelease(thrown, 0)).toBeNull();
  });
});
