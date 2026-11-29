import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { legacyIcon, normalizeIcon, normalizeOriginal, renderSquare } from "./icon-server";

const png = async (width: number, height: number, alpha = 1) =>
  new Uint8Array(await sharp({ create: { width, height, channels: 4, background: { r: 20, g: 30, b: 40, alpha } } }).png().toBuffer());

describe("icon: server checks and re-encodes", () => {
  it("the icon is always a 512×512 WebP, whatever square or legacy shape came in", async () => {
    for (const [w, h] of [[512, 512], [256, 64], [64, 256]]) {
      const r = await normalizeIcon(await png(w, h, 0.5));
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.type).toBe("image/webp");
      const m = await sharp(r.bytes).metadata();
      expect([m.width, m.height, m.format, m.hasAlpha]).toEqual([512, 512, "webp", true]);
    }
  });

  it("refuses what isn't an image, and the oversized", async () => {
    expect(await normalizeIcon(new TextEncoder().encode("<svg/>"))).toEqual({ ok: false, error: "unsupported_type" });
    // PNG magic bytes, then nothing: sniffs as PNG, doesn't decode.
    expect(await normalizeIcon(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]))).toEqual({ ok: false, error: "bad_image" });
    expect(await normalizeIcon(new Uint8Array(1024 * 1024 + 1))).toEqual({ ok: false, error: "too_large" });
    expect(await normalizeOriginal(new Uint8Array(3 * 1024 * 1024 + 1))).toEqual({ ok: false, error: "too_large" });
  });

  it("the original keeps its format, is capped at 2048 px and loses its metadata", async () => {
    const withExif = new Uint8Array(
      await sharp({ create: { width: 3000, height: 1000, channels: 3, background: "#123456" } })
        .jpeg()
        .withMetadata({ exif: { IFD0: { Copyright: "Fictional" } } })
        .toBuffer(),
    );
    const r = await normalizeOriginal(withExif);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.type).toBe("image/jpeg");
    const m = await sharp(r.bytes).metadata();
    expect([m.width, m.height]).toEqual([2048, 683]);
    expect(m.exif).toBeUndefined();
    // A small PNG stays as it is, size-wise.
    const small = await normalizeOriginal(await png(300, 120, 0));
    expect(small.ok && (await sharp(small.bytes).metadata())).toMatchObject({ width: 300, height: 120, format: "png" });
  });
});

describe("icon: a stored logo from before 0076 becomes a square icon that fills its square", () => {
  const px = async (bytes: Uint8Array, x: number, y: number) => {
    const { data } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const i = (y * 512 + x) * 4;
    return Array.from(data.subarray(i, i + 4));
  };
  const near = (a: number[], b: number[], tol = 10) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol);

  it("dark artwork on transparency → white behind it, the artwork (not its margin) filling the square", async () => {
    const r = await legacyIcon(new Uint8Array(readFileSync(new URL("../../fixtures/logos/dark-transparent.png", import.meta.url))));
    expect(r?.bg).toBe("#ffffff");
    expect(r!.crop.zoom).toBeGreaterThan(1); // the transparent margin is cut away
    const m = await sharp(r!.icon).metadata();
    expect([m.width, m.height]).toEqual([512, 512]);
    const c = await px(r!.icon, 2, 2);
    expect(c[3]).toBe(255);
  });

  it("an opaque logo with a flat edge: its artwork fills the square, on its own colour", async () => {
    const badge = new Uint8Array(
      await sharp({ create: { width: 400, height: 400, channels: 3, background: "#1d4d2b" } })
        .composite([{ input: { create: { width: 200, height: 200, channels: 3, background: "#f4efe6" } }, left: 100, top: 100 }])
        .png()
        .toBuffer(),
    );
    const r = await legacyIcon(badge);
    expect(r?.bg).toBe("#1d4d2b");
    expect(r!.crop.zoom).toBeCloseTo(2, 1);
    // The cream square now fills the icon edge to edge.
    expect(near(await px(r!.icon, 10, 10), [0xf4, 0xef, 0xe6])).toBe(true);
  });

  it("a wide wordmark: kept whole (contain), never a fragment of its letters", async () => {
    const band = new Uint8Array(
      await sharp({ create: { width: 800, height: 200, channels: 3, background: "#f4efe6" } })
        .composite([{ input: { create: { width: 500, height: 80, channels: 3, background: "#222222" } }, left: 150, top: 60 }])
        .png()
        .toBuffer(),
    );
    const r = await legacyIcon(band);
    expect(r?.bg).toBe("#f4efe6");
    // The 500×80 bar is the artwork: it spans 84% of the square (8% air each side, so the rounded
    // corners never cut it), both ends inside, band colour above and at the edges.
    expect(near(await px(r!.icon, 50, 256), [0x22, 0x22, 0x22])).toBe(true);
    expect(near(await px(r!.icon, 461, 256), [0x22, 0x22, 0x22])).toBe(true);
    expect(near(await px(r!.icon, 4, 256), [0xf4, 0xef, 0xe6])).toBe(true);
    expect(near(await px(r!.icon, 507, 256), [0xf4, 0xef, 0xe6])).toBe(true);
    expect(near(await px(r!.icon, 256, 40), [0xf4, 0xef, 0xe6])).toBe(true);
  });

  it("renderSquare matches the editor's placement (drawRect): zoom 1 on a 4:1 image leaves the bands to the background", async () => {
    const wide = new Uint8Array(await sharp({ create: { width: 400, height: 100, channels: 3, background: "#ff0000" } }).png().toBuffer());
    const out = await renderSquare(wide, { cx: 0.5, cy: 0.5, zoom: 1 }, "#0000ff");
    expect(near(await px(out, 256, 10), [0, 0, 255])).toBe(true);
    expect(near(await px(out, 256, 256), [255, 0, 0])).toBe(true);
    const cover = await renderSquare(wide, { cx: 0.5, cy: 0.5, zoom: 4 }, "#0000ff");
    expect(near(await px(cover, 256, 10), [255, 0, 0])).toBe(true);
  });
});
