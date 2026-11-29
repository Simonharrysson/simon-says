// The org icon (Slack-style, migration 0076): ONE square icon, cut from the original upload in
// "Redigera ikon". Pure maths shared by the editor (browser) and the route (validation): the crop,
// where the image lands in the square, the background, and the contrast hints.
//
// The crop is resolution-free, so it re-applies to the stored original whatever its size:
//   cx, cy  the point of the image (0–1 of its width / height) at the square's centre;
//   zoom    1 = the whole image fits inside the square (a wide wordmark with room above and
//           below); `coverZoom` = the image fills the square (the default); up to `maxZoom`.

export const ICON_SIZE = 512;
/** The original kept for re-editing: longest side at most this (the route's body limit is ~4.5 MB). */
export const ORIGINAL_MAX_SIDE = 2048;
export const ORIGINAL_MAX_BYTES = 3 * 1024 * 1024;
export const ORIGINAL_BUCKET = "org-icon-originals";
export const originalPath = (orgId: string) => `${orgId}/original`;

export interface IconCrop {
  cx: number;
  cy: number;
  zoom: number;
}

/** 'transparent' or a lower-case '#rrggbb'. */
export type IconBg = "transparent" | `#${string}`;
export const BG_WHITE = "#ffffff";
export const BG_BLACK = "#000000";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const longest = (w: number, h: number) => Math.max(w, h, 1);

/** The zoom at which the image just fills the square (its short side = the square's side). */
export function coverZoom(w: number, h: number): number {
  return longest(w, h) / Math.max(1, Math.min(w, h));
}

/** The furthest in: four times "fills the square", at least 8× (a small mark in a big margin), at most 40×. */
export function maxZoom(w: number, h: number): number {
  return Math.min(40, Math.max(8, coverZoom(w, h) * 4));
}

/** The part of the image that has content (0–1 of its width / height). */
export interface ContentBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The first crop, like Slack: the artwork FILLS the square, centred, and the admin zooms out for
 * more (down to zoom 1, the whole image). With a content box (the artwork without its
 * transparent or flat-colour margin) it is the box that fills the square, so a logo drawn with
 * room around it doesn't open as a small mark in a fat border.
 */
export function defaultCrop(w: number, h: number, box?: ContentBox | null): IconCrop {
  const b = box && box.w > 0 && box.h > 0 ? box : { x: 0, y: 0, w: 1, h: 1 };
  const side = Math.max(1, Math.min(b.w * w, b.h * h));
  return clampCrop({ cx: b.x + b.w / 2, cy: b.y + b.h / 2, zoom: longest(w, h) / side }, w, h);
}

/** How much of the square's side the image spans along each axis at a zoom. */
function extent(w: number, h: number, zoom: number) {
  const l = longest(w, h);
  return { ex: (w / l) * zoom, ey: (h / l) * zoom };
}

/** One axis: if the image is larger than the square, the square stays on the image; if smaller,
 * the image stays inside the square. Never a sliver hanging off one edge. */
function clampAxis(c: number, e: number): number {
  const a = 0.5 / e;
  const b = 1 - 0.5 / e;
  return clamp(c, Math.min(a, b), Math.max(a, b));
}

export function clampCrop(crop: IconCrop, w: number, h: number): IconCrop {
  const zoom = clamp(Number.isFinite(crop.zoom) ? crop.zoom : 1, 1, maxZoom(w, h));
  const { ex, ey } = extent(w, h, zoom);
  return { zoom, cx: clampAxis(Number.isFinite(crop.cx) ? crop.cx : 0.5, ex), cy: clampAxis(Number.isFinite(crop.cy) ? crop.cy : 0.5, ey) };
}

/** Where the image lands in a `size`-px square: the rectangle to draw it into (may overflow). */
export function drawRect(crop: IconCrop, w: number, h: number, size: number = ICON_SIZE) {
  const s = (size * crop.zoom) / longest(w, h);
  const dw = w * s;
  const dh = h * s;
  return { x: size / 2 - crop.cx * dw, y: size / 2 - crop.cy * dh, width: dw, height: dh };
}

/** Drag: the image follows the pointer by (dx, dy) px in a square `frame` px wide. */
export function panBy(crop: IconCrop, dx: number, dy: number, frame: number, w: number, h: number): IconCrop {
  const { ex, ey } = extent(w, h, crop.zoom);
  return clampCrop({ ...crop, cx: crop.cx - dx / (frame * ex), cy: crop.cy - dy / (frame * ey) }, w, h);
}

/**
 * Zoom to `zoom`, keeping the image point under the anchor (ax, ay: 0–1 across the square, the
 * centre by default) where it is, so a pinch or a wheel zooms where the fingers or cursor are.
 */
export function zoomAt(crop: IconCrop, zoom: number, w: number, h: number, ax = 0.5, ay = 0.5): IconCrop {
  const next = clamp(zoom, 1, maxZoom(w, h));
  const a = extent(w, h, crop.zoom);
  const b = extent(w, h, next);
  const sx = crop.cx + (ax - 0.5) / a.ex;
  const sy = crop.cy + (ay - 0.5) / a.ey;
  return clampCrop({ zoom: next, cx: sx - (ax - 0.5) / b.ex, cy: sy - (ay - 0.5) / b.ey }, w, h);
}

/** The zoom slider runs on a log scale (0–1000), so each step feels the same at 1× and at 20×. */
export const SLIDER_STEPS = 1000;
export function zoomToSlider(zoom: number, w: number, h: number): number {
  const max = maxZoom(w, h);
  return Math.round((Math.log(clamp(zoom, 1, max)) / Math.log(max)) * SLIDER_STEPS);
}
export function sliderToZoom(value: number, w: number, h: number): number {
  return Math.exp((clamp(value, 0, SLIDER_STEPS) / SLIDER_STEPS) * Math.log(maxZoom(w, h)));
}

/** A crop as stored (0076), rounded so the JSON stays small. */
export function cropJson(crop: IconCrop): IconCrop {
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  return { cx: r(crop.cx), cy: r(crop.cy), zoom: r(crop.zoom) };
}

/** A crop from the browser or the database, or null when it isn't one. Loose on range (clamped
 * against the image when used), strict on shape. */
export function parseCrop(v: unknown): IconCrop | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { cx, cy, zoom } = v as Record<string, unknown>;
  const ok = (n: unknown, lo: number, hi: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= lo && n <= hi;
  if (!ok(cx, -50, 50) || !ok(cy, -50, 50) || !ok(zoom, 1, 40)) return null;
  return { cx, cy, zoom };
}

// ---------------------------------------------------------------------------------------------
// Colour

/** '#abc', 'ABCDEF', '#AbCdEf' → '#aabbcc' / '#abcdef'; anything else null. */
export function normalizeHex(input: string): `#${string}` | null {
  const s = input.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`;
  if (/^[0-9a-f]{6}$/.test(s)) return `#${s}`;
  return null;
}

export function parseBg(v: unknown): IconBg | null {
  if (v === "transparent") return "transparent";
  return typeof v === "string" && /^#[0-9a-f]{6}$/.test(v) ? (v as IconBg) : null;
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG relative luminance of an sRGB colour (0–255 channels). */
export function luminance(r: number, g: number, b: number): number {
  const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function contrast(l1: number, l2: number): number {
  const [a, b] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (a + 0.05) / (b + 0.05);
}

/** The surfaces an icon sits on (globals.css --surface, light and dark). */
export const SURFACE_LIGHT = "#ffffff";
export const SURFACE_DARK = "#0a0a0a";

/**
 * What the artwork looks like, from a small RGBA sample: whether any of it is see-through, and
 * the average luminance of its visible pixels (alpha-weighted, linear), or null if it's all clear.
 */
export function inkStats(rgba: ArrayLike<number>): { transparent: boolean; ink: number | null } {
  let weight = 0;
  let sum = 0;
  let transparent = false;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    if (a < 0.98) transparent = true;
    if (a < 0.06) continue;
    weight += a;
    sum += a * luminance(rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  return { transparent, ink: weight > 0 ? sum / weight : null };
}

/** A hint is shown below 3:1 (WCAG's floor for graphics). */
export const MIN_CONTRAST = 3;

export type ContrastHint = { key: "darkMode"; suggest: "white" } | { key: "lightMode"; suggest: "black" } | { key: "low"; suggest: "white" | "black" } | null;

/**
 * A gentle hint about the chosen background, or null when it reads well: a transparent icon is
 * checked against both the light and the dark surface, a filled one against its own colour.
 */
export function contrastHint(stats: { transparent: boolean; ink: number | null }, bg: IconBg): ContrastHint {
  if (stats.ink === null) return null;
  const ink = stats.ink;
  const suggest = contrast(ink, 1) >= contrast(ink, 0) ? "white" : "black";
  if (bg === "transparent") {
    if (!stats.transparent) return null;
    if (contrast(ink, luminance(...hexToRgb(SURFACE_DARK))) < MIN_CONTRAST) return { key: "darkMode", suggest: "white" };
    if (contrast(ink, luminance(...hexToRgb(SURFACE_LIGHT))) < MIN_CONTRAST) return { key: "lightMode", suggest: "black" };
    return null;
  }
  if (!stats.transparent) return null;
  return contrast(ink, luminance(...hexToRgb(bg))) < MIN_CONTRAST ? { key: "low", suggest } : null;
}

/** The first letter for the monogram (no icon). */
export function monogram(name: string): string {
  return name.trim().charAt(0).toLocaleUpperCase("sv-SE") || "?";
}

/** The original's URL (admins only, for "Redigera ikon"), versioned like the icon's. */
export function originalUrl(orgId: string, originalAt: string | null | undefined): string | null {
  if (!originalAt) return null;
  return `/api/orgs/${orgId}/logo/original?v=${encodeURIComponent(Date.parse(originalAt).toString(36))}`;
}

/** Behind light artwork on transparency: near-black, not pure black (softer next to dark UI). */
export const BG_NEAR_BLACK = "#111111";

const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}` as IconBg;

/**
 * The background to start from (a new upload, or a stored logo from before 0076), from a small
 * RGBA sample `w`×`h` of the whole image. It is the icon's own background, filling its square:
 * - transparent artwork that vanishes on the dark surface (dark ink) → white;
 *   that vanishes on the light surface (light ink) → near-black; reads on both → transparent;
 * - an opaque image whose edge is one flat colour (a wordmark on a coloured band) → that colour,
 *   so the room around it in the square matches; otherwise → transparent (it fills or covers).
 */
export function suggestBg(rgba: ArrayLike<number>, w: number, h: number): IconBg {
  const stats = inkStats(rgba);
  if (stats.transparent) {
    if (stats.ink === null) return "transparent";
    if (contrast(stats.ink, luminance(...hexToRgb(SURFACE_DARK))) < MIN_CONTRAST) return BG_WHITE;
    if (contrast(stats.ink, luminance(...hexToRgb(SURFACE_LIGHT))) < MIN_CONTRAST) return BG_NEAR_BLACK;
    return "transparent";
  }
  const edge: [number, number, number][] = [];
  const at = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    edge.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
  };
  for (let x = 0; x < w; x++) {
    at(x, 0);
    at(x, h - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    at(0, y);
    at(w - 1, y);
  }
  if (edge.length === 0) return "transparent";
  const mean = [0, 1, 2].map((c) => edge.reduce((a, p) => a + p[c], 0) / edge.length) as [number, number, number];
  const flat = edge.every((p) => p.every((v, c) => Math.abs(v - mean[c]) <= 24));
  return flat ? toHex(...mean) : "transparent";
}

/**
 * The artwork's box in a small RGBA sample `w`×`h`: the pixels that aren't see-through (when any
 * are) or that differ from a flat edge colour (when the edge is one colour); null when the whole
 * image is content (a photo) or nothing is.
 */
export function contentBox(rgba: ArrayLike<number>, w: number, h: number): ContentBox | null {
  const { transparent } = inkStats(rgba);
  const edge = transparent ? null : suggestBg(rgba, w, h);
  const ref = edge && edge !== "transparent" ? hexToRgb(edge) : null;
  if (!transparent && !ref) return null;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const content = ref ? Math.max(Math.abs(rgba[i] - ref[0]), Math.abs(rgba[i + 1] - ref[1]), Math.abs(rgba[i + 2] - ref[2])) > 32 : rgba[i + 3] > 16;
      if (!content) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  if (x1 < 0) return null;
  return { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h };
}

/** The backfill only: near-square up to 1.25:1 either way fills the square (cover). */
export const BACKFILL_COVER_MAX_ASPECT = 1.25;

/** A kept-whole logo spans this share of the square's side, so text never runs into the rounded corners. */
export const BACKFILL_CONTAIN_SPAN = 0.84;

/**
 * The crop the one-off backfill gives a logo from before 0076 (nobody sees or adjusts it): a
 * near-square artwork fills the square (cover, like the editor's first framing); anything wider
 * or taller is kept whole (contain: the artwork, centred, on its background, with a margin), so a wordmark never
 * becomes a fragment of its letters. Measured on the artwork's box when there is one.
 */
export function backfillCrop(w: number, h: number, box?: ContentBox | null): IconCrop {
  const b = box && box.w > 0 && box.h > 0 ? box : { x: 0, y: 0, w: 1, h: 1 };
  const bw = b.w * w;
  const bh = b.h * h;
  const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
  if (aspect <= BACKFILL_COVER_MAX_ASPECT) return defaultCrop(w, h, box);
  const zoom = (BACKFILL_CONTAIN_SPAN * longest(w, h)) / Math.max(1, bw, bh);
  return clampCrop({ cx: b.x + b.w / 2, cy: b.y + b.h / 2, zoom }, w, h);
}
