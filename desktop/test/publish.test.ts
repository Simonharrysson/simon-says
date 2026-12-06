import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobNotFoundError } from "@vercel/blob";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEED_MAX_AGE, PREFIX, VERSIONED_MAX_AGE, publish, readToken } from "../scripts/publish.mjs";

const V = "0.2.0";
const VERSIONED = [`SimonSays-${V}-arm64.dmg`, `SimonSays-${V}-arm64.dmg.blockmap`, `SimonSays-${V}-arm64.zip`, `SimonSays-${V}-arm64.zip.blockmap`];

let dist: string;

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "publish-test-"));
  for (const f of VERSIONED) writeFileSync(join(dist, f), "x");
  writeFileSync(join(dist, "SimonSays-0.1.0-arm64.zip"), "old"); // an older build: never uploaded
  writeFileSync(join(dist, "latest-mac.yml"), `version: ${V}\n`);
  mkdirSync(join(dist, "mac-arm64", "Simon Says.app"), { recursive: true });
});

afterEach(() => rmSync(dist, { recursive: true, force: true }));

/** A fake @vercel/blob: nothing is in the store unless `present` says so. */
function fakeBlob(present: string[] = [], headError?: Error) {
  const order: string[] = [];
  return {
    BlobNotFoundError,
    order,
    head: vi.fn(async (path: string) => {
      if (headError) throw headError;
      if (present.includes(path)) return { pathname: path };
      throw new BlobNotFoundError();
    }),
    put: vi.fn(async (path: string, body: unknown) => {
      // Drain streams so the temp files close before cleanup.
      if (body && typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function") for await (const _ of body as AsyncIterable<unknown>);
      order.push(path);
      return { pathname: path };
    }),
  };
}

function run(opts: { blob?: ReturnType<typeof fakeBlob>; exec?: (cmd: string, args: string[]) => void; dryRun?: boolean } = {}) {
  const blob = opts.blob ?? fakeBlob();
  const exec = vi.fn(opts.exec ?? (() => undefined));
  const log = vi.fn();
  const error = vi.fn();
  const result = publish({ dist, version: V, dryRun: opts.dryRun, exec, blob, token: "tok", log, error });
  return { result: result as Promise<number>, blob, exec, log, error };
}

describe("publish", () => {
  it("uploads the version's files under desktop/mac/, never overwriting them, and the feed last", async () => {
    const { result, blob } = run();
    expect(await result).toBe(0);
    expect(blob.order).toEqual([...VERSIONED.map((f) => `${PREFIX}${f}`), `${PREFIX}latest-mac.yml`]);
    for (const f of VERSIONED) {
      expect(blob.head).toHaveBeenCalledWith(`${PREFIX}${f}`, { token: "tok" });
      const call = blob.put.mock.calls.find(([p]) => p === `${PREFIX}${f}`)!;
      expect(call[2]).toMatchObject({ access: "public", token: "tok", addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: VERSIONED_MAX_AGE, multipart: true });
    }
    const feed = blob.put.mock.calls.find(([p]) => p === `${PREFIX}latest-mac.yml`)!;
    expect(feed[2]).toMatchObject({ access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "text/yaml", cacheControlMaxAge: FEED_MAX_AGE });
    expect(FEED_MAX_AGE).toBeLessThanOrEqual(60);
    const type = (f: string) => blob.put.mock.calls.find(([p]) => p === `${PREFIX}${f}`)![2].contentType;
    expect(type(`SimonSays-${V}-arm64.dmg`)).toBe("application/x-apple-diskimage");
    expect(type(`SimonSays-${V}-arm64.zip`)).toBe("application/zip");
    expect(type(`SimonSays-${V}-arm64.zip.blockmap`)).toBe("application/octet-stream");
    // Only latest-mac.yml may ever overwrite.
    expect(blob.put.mock.calls.filter(([, , o]) => o.allowOverwrite).map(([p]) => p)).toEqual([`${PREFIX}latest-mac.yml`]);
  });

  it("refuses, uploading nothing, when a file of this version is already published", async () => {
    const { result, blob, error } = run({ blob: fakeBlob([`${PREFIX}SimonSays-${V}-arm64.zip`]) });
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toMatch(/already published.*Bump the version/);
  });

  it("refuses, uploading nothing, when the store can't be checked", async () => {
    const { result, blob } = run({ blob: fakeBlob([], new Error("Access denied")) });
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
  });

  it.each([
    ["codesign", /codesign --verify/],
    ["spctl", /spctl -a -t exec/],
    ["xcrun", /stapler validate/],
  ])("refuses, touching nothing in the store, when %s fails", async (failing, message) => {
    const { result, blob, error } = run({
      exec: (cmd) => {
        if (cmd === failing) throw Object.assign(new Error("fail"), { stderr: "rejected" });
      },
    });
    expect(await result).toBe(1);
    expect(blob.head).not.toHaveBeenCalled();
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toMatch(message);
  });

  it("checks the app (signature, Gatekeeper, ticket) and staples on every dmg", async () => {
    const { result, exec } = run();
    expect(await result).toBe(0);
    const app = join(dist, "mac-arm64", "Simon Says.app");
    expect(exec).toHaveBeenCalledWith("codesign", ["--verify", "--deep", "--strict", app]);
    expect(exec).toHaveBeenCalledWith("spctl", ["-a", "-t", "exec", app]);
    expect(exec).toHaveBeenCalledWith("xcrun", ["stapler", "validate", app]);
    expect(exec).toHaveBeenCalledWith("xcrun", ["stapler", "validate", join(dist, `SimonSays-${V}-arm64.dmg`)]);
  });

  it("refuses without a built app to check", async () => {
    rmSync(join(dist, "mac-arm64"), { recursive: true });
    const { result, blob, error } = run();
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toMatch(/no built app/);
  });

  it("refuses without a build of this version or without the feed", async () => {
    rmSync(join(dist, "latest-mac.yml"));
    const { result, blob } = run();
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
  });

  it("dry run lists the files and touches nothing in the store", async () => {
    const { result, blob, log } = run({ dryRun: true });
    expect(await result).toBe(0);
    expect(blob.head).not.toHaveBeenCalled();
    expect(blob.put).not.toHaveBeenCalled();
    expect(log.mock.calls.map(([l]) => l).join("\n")).toContain(`would upload ${PREFIX}latest-mac.yml`);
  });
});

describe("readToken", () => {
  it("reads BLOB_READ_WRITE_TOKEN from the env file", () => {
    const env = join(dist, ".env");
    writeFileSync(env, 'OTHER=1\nBLOB_READ_WRITE_TOKEN="vercel_blob_rw_abc_123"\n');
    expect(readToken(env)).toBe("vercel_blob_rw_abc_123");
    writeFileSync(env, "OTHER=1\n");
    expect(() => readToken(env)).toThrow(/BLOB_READ_WRITE_TOKEN missing/);
  });
});
