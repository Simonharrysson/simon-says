import yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { updateFeedEntry } from "../scripts/dist.mjs";

const FEED = `version: 0.2.0
files:
  - url: SimonSays-0.2.0-arm64.zip
    sha512: zipsha
    size: 100
  - url: SimonSays-0.2.0-arm64.dmg
    sha512: oldsha
    size: 200
path: SimonSays-0.2.0-arm64.zip
sha512: zipsha
releaseDate: '2026-12-06T12:00:00.000Z'
`;

describe("updateFeedEntry", () => {
  it("rewrites only the stapled dmg's sha512 and size", () => {
    const out = yaml.load(updateFeedEntry(FEED, "SimonSays-0.2.0-arm64.dmg", { sha512: "newsha", size: 250 })) as Record<string, unknown>;
    expect(out).toEqual({
      version: "0.2.0",
      files: [
        { url: "SimonSays-0.2.0-arm64.zip", sha512: "zipsha", size: 100 },
        { url: "SimonSays-0.2.0-arm64.dmg", sha512: "newsha", size: 250 },
      ],
      path: "SimonSays-0.2.0-arm64.zip",
      sha512: "zipsha",
      releaseDate: "2026-12-06T12:00:00.000Z",
    });
  });

  it("refuses a file the feed doesn't list", () => {
    expect(() => updateFeedEntry(FEED, "SimonSays-0.2.0-x64.dmg", { sha512: "x", size: 1 })).toThrow(/no entry/);
  });
});
