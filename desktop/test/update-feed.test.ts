import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UPDATE_FEED_URL } from "../src/config";
import { FEED_URL } from "../scripts/publish.mjs";

describe("update feed", () => {
  it("is the Vercel Blob store's desktop/mac/ folder, over https", () => {
    expect(UPDATE_FEED_URL).toBe("https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com/desktop/mac/");
  });

  it("is the same place the upload script writes to and electron-builder records", () => {
    expect(FEED_URL).toBe(UPDATE_FEED_URL);
    const yml = readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8");
    expect(/^publish:\n\s+provider: generic\n\s+url: (\S+)$/m.exec(yml)?.[1]).toBe(UPDATE_FEED_URL);
  });
});
