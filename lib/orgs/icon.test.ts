import { describe, expect, it } from "vitest";
import {
  BG_BLACK,
  BG_NEAR_BLACK,
  suggestBg,
  clampCrop,
  contrast,
  contrastHint,
  coverZoom,
  cropJson,
  backfillCrop,
  contentBox,
  defaultCrop,
  drawRect,
  inkStats,
  luminance,
  maxZoom,
  monogram,
  normalizeHex,
  panBy,
  parseBg,
  parseCrop,
  sliderToZoom,
  zoomAt,
  zoomToSlider,
} from "./icon";

const close = (a: number, b: number, eps = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("icon crop", () => {
  it("zoom 1 fits the whole image in the square; cover fills it", () => {
    // A 4:1 wordmark at zoom 1: full width, a quarter of the height, centred.
    expect(drawRect({ cx: 0.5, cy: 0.5, zoom: 1 }, 1200, 300, 512)).toEqual({ x: 0, y: 192, width: 512, height: 128 });
    expect(coverZoom(1200, 300)).toBe(4);
    const cover = drawRect({ cx: 0.5, cy: 0.5, zoom: 4 }, 1200, 300, 512);
    expect([cover.width, cover.height, cover.y]).toEqual([2048, 512, 0]);
    // A square: contain and cover are the same.
    expect(drawRect({ cx: 0.5, cy: 0.5, zoom: 1 }, 800, 800, 512)).toEqual({ x: 0, y: 0, width: 512, height: 512 });
  });

  it("the render size is resolution-free: the same crop on a 2× original lands in the same place", () => {
    const crop = { cx: 0.3, cy: 0.6, zoom: 2.5 };
    expect(drawRect(crop, 600, 400, 512)).toEqual(drawRect(crop, 1200, 800, 512));
    // And scales with the output square.
    const big = drawRect(crop, 600, 400, 512);
    const small = drawRect(crop, 600, 400, 48);
    close(small.x, (big.x * 48) / 512);
    close(small.width, (big.width * 48) / 512);
  });

  it("a new upload opens like Slack: the artwork fills the square (cover), centred; zoom out for more", () => {
    expect(defaultCrop(800, 800)).toEqual({ cx: 0.5, cy: 0.5, zoom: 1 });
    expect(defaultCrop(1200, 900).zoom).toBeCloseTo(4 / 3);
    expect(defaultCrop(1200, 300)).toEqual({ cx: 0.5, cy: 0.5, zoom: 4 });
    expect(defaultCrop(300, 1200)).toEqual({ cx: 0.5, cy: 0.5, zoom: 4 });
    // A mark drawn with a margin: its box (the middle half) fills the square, not the whole canvas.
    expect(defaultCrop(800, 800, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 })).toEqual({ cx: 0.5, cy: 0.5, zoom: 2 });
    // An off-centre box is centred on.
    const c = defaultCrop(800, 800, { x: 0.1, y: 0.2, w: 0.4, h: 0.4 });
    expect(c.zoom).toBeCloseTo(2.5);
    expect(c.cx).toBeCloseTo(0.3);
    expect(c.cy).toBeCloseTo(0.4);
  });

  it("finds the artwork's box: inside transparency, or inside a flat edge colour; none for a photo", () => {
    const img = (w: number, h: number, px: (x: number, y: number) => [number, number, number, number]) => {
      const out: number[] = [];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push(...px(x, y));
      return out;
    };
    const inner = (x: number, y: number) => x >= 2 && x < 6 && y >= 3 && y < 5;
    expect(contentBox(img(8, 8, (x, y) => (inner(x, y) ? [0, 0, 0, 255] : [0, 0, 0, 0])), 8, 8)).toEqual({ x: 0.25, y: 0.375, w: 0.5, h: 0.25 });
    expect(contentBox(img(8, 8, (x, y) => (inner(x, y) ? [0, 0, 0, 255] : [250, 240, 230, 255])), 8, 8)).toEqual({ x: 0.25, y: 0.375, w: 0.5, h: 0.25 });
    expect(contentBox(img(8, 8, (x, y) => [x * 30, y * 30, 90, 255]), 8, 8)).toBeNull();
    expect(contentBox(img(4, 4, () => [0, 0, 0, 0]), 4, 4)).toBeNull();
  });

  it("clamps zoom to [1, max] and never lets a sliver hang off an edge", () => {
    expect(clampCrop({ cx: 0.5, cy: 0.5, zoom: 0.2 }, 800, 800).zoom).toBe(1);
    expect(clampCrop({ cx: 0.5, cy: 0.5, zoom: 999 }, 800, 800).zoom).toBe(maxZoom(800, 800));
    expect(maxZoom(1200, 300)).toBe(16);
    // A square at zoom 2: the square stays on the image (cx in [0.25, 0.75]).
    expect(clampCrop({ cx: 0, cy: 1, zoom: 2 }, 800, 800)).toEqual({ cx: 0.25, cy: 0.75, zoom: 2 });
    // A wordmark at zoom 1 is narrower than the square vertically: it stays inside (cy pinned to 0.5 here
    // since its height is a quarter of the square: cy in [1 - 2, 2] → anything in [-1, 2]).
    const c = clampCrop({ cx: 0.9, cy: 3, zoom: 1 }, 1200, 300);
    expect(c.cx).toBe(0.5); // full width: no horizontal play
    expect(c.cy).toBe(2); // the image's top edge sits at the square's top
    const r = drawRect(c, 1200, 300, 512);
    expect(r.y).toBe(0);
    // Garbage in, centred out.
    expect(clampCrop({ cx: NaN, cy: Infinity, zoom: NaN }, 800, 800)).toEqual({ cx: 0.5, cy: 0.5, zoom: 1 });
  });

  it("pans with the pointer, in frame pixels", () => {
    // A square at zoom 2 in a 200 px frame: the image is 400 px wide, so 40 px is 0.1 of it.
    const c = panBy({ cx: 0.5, cy: 0.5, zoom: 2 }, 40, -20, 200, 800, 800);
    close(c.cx, 0.4);
    close(c.cy, 0.55);
    // At zoom 1 there's nothing to pan.
    expect(panBy({ cx: 0.5, cy: 0.5, zoom: 1 }, 50, 50, 200, 800, 800)).toEqual({ cx: 0.5, cy: 0.5, zoom: 1 });
  });

  it("zooms around the anchor: the image point under the cursor stays put", () => {
    const start = { cx: 0.5, cy: 0.5, zoom: 2 };
    const before = drawRect(start, 800, 800, 200);
    const next = zoomAt(start, 3, 800, 800, 0.75, 0.25);
    const after = drawRect(next, 800, 800, 200);
    // The source point under (150, 50) in frame px is the same before and after.
    const src = (r: typeof before) => [(150 - r.x) / r.width, (50 - r.y) / r.height];
    close(src(before)[0], src(after)[0]);
    close(src(before)[1], src(after)[1]);
    // Zooming at the centre keeps the centre.
    expect(zoomAt({ cx: 0.4, cy: 0.6, zoom: 2 }, 3, 800, 800)).toEqual({ cx: 0.4, cy: 0.6, zoom: 3 });
  });

  it("the slider is logarithmic and round-trips", () => {
    expect(zoomToSlider(1, 800, 800)).toBe(0);
    expect(zoomToSlider(maxZoom(800, 800), 800, 800)).toBe(1000);
    expect(maxZoom(800, 800)).toBe(8);
    expect(zoomToSlider(Math.sqrt(8), 800, 800)).toBe(500); // half-way on a log scale
    close(sliderToZoom(500, 800, 800), Math.sqrt(8));
    for (const z of [1, 1.7, 3.2, 9]) close(sliderToZoom(zoomToSlider(z, 1200, 300), 1200, 300), z, 0.02);
  });

  it("stores a small, strictly shaped crop", () => {
    expect(cropJson({ cx: 0.123456789, cy: 0.5, zoom: 1.99999 })).toEqual({ cx: 0.1235, cy: 0.5, zoom: 2 });
    expect(parseCrop({ cx: 0.5, cy: 0.5, zoom: 2 })).toEqual({ cx: 0.5, cy: 0.5, zoom: 2 });
    expect(parseCrop({ cx: 0.5, cy: 0.5, zoom: 0.5 })).toBeNull();
    expect(parseCrop({ cx: "0.5", cy: 0.5, zoom: 2 })).toBeNull();
    expect(parseCrop([0.5, 0.5, 2])).toBeNull();
    expect(parseCrop(null)).toBeNull();
    expect(parseCrop({ cx: 0.5, cy: 0.5, zoom: Infinity })).toBeNull();
  });
});

describe("icon colour", () => {
  it("normalizes hex input", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex(" 1a2B3c ")).toBe("#1a2b3c");
    expect(normalizeHex("#12345")).toBeNull();
    expect(normalizeHex("red")).toBeNull();
    expect(parseBg("transparent")).toBe("transparent");
    expect(parseBg("#00ff00")).toBe("#00ff00");
    expect(parseBg("#00FF00")).toBeNull(); // stored lower-case only (the DB check agrees)
    expect(parseBg("url(x)")).toBeNull();
    expect(parseBg(undefined)).toBeNull();
  });

  it("computes WCAG contrast", () => {
    expect(luminance(255, 255, 255)).toBeCloseTo(1);
    expect(luminance(0, 0, 0)).toBe(0);
    expect(contrast(1, 0)).toBeCloseTo(21);
    expect(contrast(0.5, 0.5)).toBe(1);
  });

  it("reads the artwork: transparency and the average ink", () => {
    // Two pixels: opaque near-black and fully clear.
    expect(inkStats([20, 20, 20, 255, 0, 0, 0, 0])).toEqual({ transparent: true, ink: luminance(20, 20, 20) });
    expect(inkStats([255, 255, 255, 255])).toEqual({ transparent: false, ink: 1 });
    expect(inkStats([0, 0, 0, 0])).toEqual({ transparent: true, ink: null });
  });

  it("hints gently when the icon won't read", () => {
    const darkInk = { transparent: true, ink: luminance(20, 30, 40) };
    const lightInk = { transparent: true, ink: luminance(240, 240, 240) };
    const midInk = { transparent: true, ink: luminance(128, 128, 128) };
    // Dark artwork on transparency vanishes in dark mode: suggest white.
    expect(contrastHint(darkInk, "transparent")).toEqual({ key: "darkMode", suggest: "white" });
    // White artwork vanishes in light mode: suggest black.
    expect(contrastHint(lightInk, "transparent")).toEqual({ key: "lightMode", suggest: "black" });
    // Mid grey reads on both.
    expect(contrastHint(midInk, "transparent")).toBeNull();
    // A filled background is checked against itself.
    expect(contrastHint(darkInk, "#ffffff")).toBeNull();
    expect(contrastHint(darkInk, BG_BLACK)).toEqual({ key: "low", suggest: "white" });
    expect(contrastHint(lightInk, "#fafafa")).toEqual({ key: "low", suggest: "black" });
    // An opaque photo covers its background: nothing to say.
    expect(contrastHint({ transparent: false, ink: 0.01 }, "transparent")).toBeNull();
    expect(contrastHint({ transparent: true, ink: null }, "transparent")).toBeNull();
  });

  it("monogram", () => {
    expect(monogram("  ödla klubb")).toBe("Ö");
    expect(monogram("   ")).toBe("?");
  });
});

describe("suggestBg: the icon's own background to start from", () => {
  const img = (w: number, h: number, px: (x: number, y: number) => [number, number, number, number]) => {
    const out: number[] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push(...px(x, y));
    return out;
  };
  const centre = (x: number, y: number) => x > 2 && x < 9 && y > 2 && y < 9;
  it("dark artwork on transparency → white; light → near-black; mid-grey → none", () => {
    expect(suggestBg(img(12, 12, (x, y) => (centre(x, y) ? [15, 20, 40, 255] : [0, 0, 0, 0])), 12, 12)).toBe("#ffffff");
    expect(suggestBg(img(12, 12, (x, y) => (centre(x, y) ? [245, 245, 245, 255] : [0, 0, 0, 0])), 12, 12)).toBe(BG_NEAR_BLACK);
    expect(suggestBg(img(12, 12, (x, y) => (centre(x, y) ? [128, 128, 128, 255] : [0, 0, 0, 0])), 12, 12)).toBe("transparent");
    expect(suggestBg(img(4, 4, () => [0, 0, 0, 0]), 4, 4)).toBe("transparent");
  });
  it("an opaque image: its flat edge colour, or none for a photo", () => {
    expect(suggestBg(img(12, 12, (x, y) => (centre(x, y) ? [255, 255, 255, 255] : [16, 80, 48, 255])), 12, 12)).toBe("#105030");
    expect(suggestBg(img(12, 12, (x, y) => [x * 20, y * 20, 100, 255]), 12, 12)).toBe("transparent");
  });
});

describe("backfillCrop: the one-off backfill keeps wordmarks whole", () => {
  it("near-square (≤ 1.25:1 either way) → cover, like the editor", () => {
    expect(backfillCrop(800, 800)).toEqual(defaultCrop(800, 800));
    expect(backfillCrop(1000, 820)).toEqual(defaultCrop(1000, 820));
    expect(backfillCrop(820, 1000).zoom).toBeCloseTo(1000 / 820);
    // Measured on the artwork: a square mark in a wide canvas still fills the square.
    expect(backfillCrop(1200, 300, { x: 0.4, y: 0.1, w: 0.2, h: 0.8 })).toEqual(defaultCrop(1200, 300, { x: 0.4, y: 0.1, w: 0.2, h: 0.8 }));
  });
  it("wider or taller → contain: the whole artwork, centred", () => {
    expect(backfillCrop(1200, 300)).toEqual({ cx: 0.5, cy: 0.5, zoom: 1 });
    expect(backfillCrop(300, 1200)).toEqual({ cx: 0.5, cy: 0.5, zoom: 1 });
    expect(backfillCrop(1300, 1000).zoom).toBe(1); // 1.3:1 is past the line
    // A wordmark with a margin: its box (80% wide) spans 84% of the square, 8% air on each side
    // so the rounded corners never cut the letters.
    const c = backfillCrop(1000, 1000, { x: 0.1, y: 0.4, w: 0.8, h: 0.2 });
    expect(c.zoom).toBeCloseTo(1.25 * 0.84);
    const r = drawRect(c, 1000, 1000, 512);
    expect(r.x + 0.1 * r.width).toBeCloseTo(512 * 0.08, 5);
    expect(r.x + 0.9 * r.width).toBeCloseTo(512 * 0.92, 5);
  });
});
