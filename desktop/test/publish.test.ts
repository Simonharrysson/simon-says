import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobNotFoundError } from "@vercel/blob";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEED_MAX_AGE, PREFIX, VERSIONED_MAX_AGE, publish, readToken } from "../scripts/publish.mjs";

const V = "0.2.0";
const DMG = `SimonSays-${V}-arm64.dmg`;
const ZIP = `SimonSays-${V}-arm64.zip`;
const VERSIONED = [DMG, `${DMG}.blockmap`, ZIP, `${ZIP}.blockmap`];
const content = (f: string) => `contents of ${f}`;
const sha512 = (s: string) => createHash("sha512").update(s).digest("base64");

let dist: string;

/** latest-mac.yml as electron-builder writes it, for the files in dist. */
function writeFeed(over: { version?: string; files?: { url: string; sha512: string; size: number }[]; path?: string; sha512?: string } = {}) {
  const files = over.files ?? [ZIP, DMG].map((f) => ({ url: f, sha512: sha512(content(f)), size: content(f).length }));
  const lines = [`version: ${over.version ?? V}`, "files:"];
  for (const f of files) lines.push(`  - url: ${f.url}`, `    sha512: ${f.sha512}`, `    size: ${f.size}`);
  lines.push(`path: ${over.path ?? ZIP}`, `sha512: ${over.sha512 ?? sha512(content(ZIP))}`, "releaseDate: '2026-12-06T12:00:00.000Z'");
  writeFileSync(join(dist, "latest-mac.yml"), `${lines.join("\n")}\n`);
}

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "publish-test-"));
  for (const f of VERSIONED) writeFileSync(join(dist, f), content(f));
  writeFileSync(join(dist, "SimonSays-0.1.0-arm64.zip"), "old"); // an older build: never uploaded
  writeFeed();
  mkdirSync(join(dist, "mac-arm64", "Simon Says.app"), { recursive: true });
});

afterEach(() => rmSync(dist, { recursive: true, force: true }));

/** A fake @vercel/blob: nothing is in the store unless `present` (path -> stored contents) says so. */
function fakeBlob(present: Record<string, string> = {}, headError?: Error) {
  const order: string[] = [];
  return {
    BlobNotFoundError,
    order,
    present,
    head: vi.fn(async (path: string) => {
      if (headError) throw headError;
      if (path in present) return { pathname: path, size: present[path].length, url: `https://store.test/${path}` };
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
  // The stored file's sha512, as publish would compute it by downloading the public URL.
  const remoteSha512 = vi.fn(async (url: string) => sha512(blob.present[url.replace("https://store.test/", "")]));
  const result = publish({ dist, version: V, dryRun: opts.dryRun, exec, blob, token: "tok", log, error, remoteSha512 });
  return { result: result as Promise<number>, blob, exec, log, error, remoteSha512 };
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

  it("refuses, uploading nothing, when a file of this version is already published with other contents", async () => {
    const { result, blob, error } = run({ blob: fakeBlob({ [`${PREFIX}${ZIP}`]: "something else" }) });
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toMatch(/already published.*Bump the version/s);
    expect(error.mock.calls[0][0]).toContain(`${PREFIX}${ZIP}`);
  });

  it("refuses when a stored file has the same size but other contents (checked by sha512)", async () => {
    const same = "y".repeat(content(ZIP).length);
    const { result, blob, error, remoteSha512 } = run({ blob: fakeBlob({ [`${PREFIX}${ZIP}`]: same }) });
    expect(await result).toBe(1);
    expect(remoteSha512).toHaveBeenCalledWith(`https://store.test/${PREFIX}${ZIP}`);
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toContain(`${PREFIX}${ZIP}`);
  });

  it("after a partial upload, skips files already stored identically and uploads the rest, feed last", async () => {
    const { result, blob, log } = run({ blob: fakeBlob({ [`${PREFIX}${DMG}`]: content(DMG), [`${PREFIX}${DMG}.blockmap`]: content(`${DMG}.blockmap`) }) });
    expect(await result).toBe(0);
    expect(blob.order).toEqual([`${PREFIX}${ZIP}`, `${PREFIX}${ZIP}.blockmap`, `${PREFIX}latest-mac.yml`]);
    expect(log.mock.calls.map(([l]) => l).join("\n")).toContain(`already uploaded (identical) ${PREFIX}${DMG}`);
  });

  it("refuses when latest-mac.yml is for another version", async () => {
    writeFeed({ version: "0.1.9" });
    const { result, blob, error } = run();
    expect(await result).toBe(1);
    expect(blob.head).not.toHaveBeenCalled();
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toMatch(/latest-mac\.yml.*0\.1\.9/);
  });

  it("refuses when latest-mac.yml names a file that isn't being uploaded", async () => {
    writeFeed({ files: [{ url: "SimonSays-0.2.0-x64.zip", sha512: sha512("z"), size: 1 }] });
    const { result, blob, error } = run();
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toContain("SimonSays-0.2.0-x64.zip");
  });

  it("refuses when latest-mac.yml's path isn't being uploaded", async () => {
    writeFeed({ path: "SimonSays-0.1.0-arm64.zip", sha512: sha512("old") });
    const { result, blob } = run();
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
  });

  it("refuses when a sha512 in latest-mac.yml doesn't match the local file", async () => {
    writeFeed({ files: [{ url: ZIP, sha512: sha512("tampered"), size: content(ZIP).length }] });
    const { result, blob, error } = run();
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toMatch(/sha512/);
    writeFeed({ sha512: sha512("tampered") }); // the top-level sha512 (for path) too
    const again = run();
    expect(await again.result).toBe(1);
    expect(again.blob.put).not.toHaveBeenCalled();
  });

  it("refuses when latest-mac.yml has no files", async () => {
    writeFeed({ files: [] });
    const { result, blob } = run();
    expect(await result).toBe(1);
    expect(blob.put).not.toHaveBeenCalled();
  });

  it("only picks files of exactly this version (0.2.0 is not 0.2.01 or 10.2.0)", async () => {
    for (const f of ["SimonSays-0.2.01-arm64.zip", "SimonSays-10.2.0-arm64.zip", "SimonSays-0x2x0-arm64.zip", "SimonSays-0.2.0.1-arm64.zip"]) writeFileSync(join(dist, f), "other");
    writeFileSync(join(dist, `SimonSays-${V}.dmg`), content(`SimonSays-${V}.dmg`)); // `-${version}.` matches
    const { result, blob } = run({ dryRun: false });
    expect(await result).toBe(0);
    expect(blob.order).toEqual([...VERSIONED, `SimonSays-${V}.dmg`].sort().map((f) => `${PREFIX}${f}`).concat(`${PREFIX}latest-mac.yml`));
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
    writeFileSync(env, 'OTHER=1\nBLOB_READ_WRITE_TOKEN="placeholder"\n');
    expect(readToken(env)).toBe("placeholder");
    writeFileSync(env, "OTHER=1\n");
    expect(() => readToken(env)).toThrow(/BLOB_READ_WRITE_TOKEN missing/);
  });
});
