import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { notarizeAndStapleDmgs, updateFeedEntry } from "../scripts/dist.mjs";

const ZIP = "SimonSays-0.2.0-arm64.zip";
const DMG = "SimonSays-0.2.0-arm64.dmg";

const FEED = `version: 0.2.0
files:
  - url: ${ZIP}
    sha512: zipsha
    size: 100
  - url: ${DMG}
    sha512: oldsha
    size: 200
path: ${ZIP}
sha512: zipsha
releaseDate: '2026-12-06T12:00:00.000Z'
`;

type Feed = { files: { url: string; sha512: string; size: number }[]; path: string; sha512: string };

describe("updateFeedEntry", () => {
  it("rewrites only the stapled dmg's sha512 and size", () => {
    const out = yaml.load(updateFeedEntry(FEED, DMG, { sha512: "newsha", size: 250 }));
    expect(out).toEqual({
      version: "0.2.0",
      files: [
        { url: ZIP, sha512: "zipsha", size: 100 },
        { url: DMG, sha512: "newsha", size: 250 },
      ],
      path: ZIP,
      sha512: "zipsha",
      releaseDate: "2026-12-06T12:00:00.000Z",
    });
  });

  it("also rewrites the top-level sha512 when path is that file", () => {
    const feed = FEED.replace(`path: ${ZIP}\nsha512: zipsha`, `path: ${DMG}\nsha512: oldsha`);
    const out = yaml.load(updateFeedEntry(feed, DMG, { sha512: "newsha", size: 250 })) as Feed;
    expect(out.path).toBe(DMG);
    expect(out.sha512).toBe("newsha");
    expect(out.files[1]).toEqual({ url: DMG, sha512: "newsha", size: 250 });
    expect(out.files[0].sha512).toBe("zipsha");
  });

  it("refuses a file the feed doesn't list", () => {
    expect(() => updateFeedEntry(FEED, "SimonSays-0.2.0-x64.dmg", { sha512: "x", size: 1 })).toThrow(/no entry/);
  });
});

describe("notarizeAndStapleDmgs", () => {
  let dist: string;
  let calls: string[];

  beforeEach(() => {
    dist = mkdtempSync(join(tmpdir(), "dist-test-"));
    writeFileSync(join(dist, "latest-mac.yml"), FEED);
    writeFileSync(join(dist, DMG), "dmg");
    writeFileSync(join(dist, "SimonSays-0.1.0-arm64.dmg"), "stale"); // an older build: not in the feed
    writeFileSync(join(dist, "SimonSays-0.2.0-x64.dmg"), "other arch"); // not in the feed
    calls = [];
  });
  afterEach(() => rmSync(dist, { recursive: true, force: true }));

  const run = (status: string) =>
    notarizeAndStapleDmgs({
      dist,
      profile: "prof",
      keychain: "kc",
      log: () => {},
      exec: (cmd: string, args: string[]) => {
        calls.push(`${cmd} ${args.slice(0, 2).join(" ")} ${args[2] ?? ""}`.trim());
        return args[1] === "submit" ? JSON.stringify({ id: "sub-1", status }) : "";
      },
      buildBlockMap: async (file: string) => {
        calls.push(`blockmap ${file}`);
        return { sha512: "newsha", size: 250 };
      },
    });

  it("notarises, staples and validates only the dmgs named in latest-mac.yml, before the blockmap and feed update", async () => {
    await run("Accepted");
    const file = join(dist, DMG);
    expect(calls).toEqual([`xcrun notarytool submit ${file}`, `xcrun stapler staple ${file}`, `xcrun stapler validate ${file}`, `blockmap ${file}`]);
    const feed = yaml.load(readFileSync(join(dist, "latest-mac.yml"), "utf8")) as Feed;
    expect(feed.files[1]).toEqual({ url: DMG, sha512: "newsha", size: 250 });
  });

  it("refuses unless Apple accepted the dmg, names the log command, and leaves the feed alone", async () => {
    await expect(run("Invalid")).rejects.toThrow(/status Invalid.*xcrun notarytool log sub-1 --keychain-profile prof/);
    expect(calls).toEqual([`xcrun notarytool submit ${join(dist, DMG)}`]);
    expect(readFileSync(join(dist, "latest-mac.yml"), "utf8")).toBe(FEED);
  });
});
