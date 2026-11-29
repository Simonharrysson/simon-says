// Server code (sharp). No `server-only` marker: the backfill script and its e2e run it in plain Node.
import sharp from "sharp";
import { LOGO_MAX_BYTES, sniffImage, type LogoType } from "./logo";
import { ICON_SIZE, ORIGINAL_MAX_BYTES, ORIGINAL_MAX_SIDE, backfillCrop, contentBox, drawRect, hexToRgb, suggestBg, type IconBg, type IconCrop } from "./icon";

// The route's checks on what the browser sends (0076). Nothing is stored as it came: the bytes
// must sniff as PNG/JPEG/WebP, decode within a pixel limit, and are re-encoded here (metadata and
// anything hidden after the image data dropped).

/** A decode limit far above any real logo (a 2048² original is 4 MP). */
const MAX_INPUT_PIXELS = 40_000_000;

export type Normalized = { ok: true; bytes: Uint8Array; type: LogoType } | { ok: false; error: "too_large" | "unsupported_type" | "bad_image" };

/**
 * The square icon: always a 512×512 WebP. The editor already rendered it square at 512; an older
 * browser tab may still send the uncropped logo (PR #67), which is fitted whole into the square.
 */
export async function normalizeIcon(input: Uint8Array): Promise<Normalized> {
  if (input.byteLength > LOGO_MAX_BYTES) return { ok: false, error: "too_large" };
  if (!sniffImage(input)) return { ok: false, error: "unsupported_type" };
  try {
    const out = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false })
      .rotate()
      .resize(ICON_SIZE, ICON_SIZE, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 90, alphaQuality: 100, effort: 4 })
      .toBuffer();
    if (out.byteLength > LOGO_MAX_BYTES) return { ok: false, error: "too_large" };
    return { ok: true, bytes: new Uint8Array(out), type: "image/webp" };
  } catch {
    return { ok: false, error: "bad_image" };
  }
}

/**
 * The original kept for "Redigera ikon": its own format, upright (EXIF orientation applied, then
 * every tag dropped: no GPS from a phone photo), longest side at most 2048 px.
 */
export async function normalizeOriginal(input: Uint8Array): Promise<Normalized> {
  if (input.byteLength > ORIGINAL_MAX_BYTES) return { ok: false, error: "too_large" };
  const type = sniffImage(input);
  if (!type) return { ok: false, error: "unsupported_type" };
  try {
    let img = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false })
      .rotate()
      .resize(ORIGINAL_MAX_SIDE, ORIGINAL_MAX_SIDE, { fit: "inside", withoutEnlargement: true });
    img = type === "image/jpeg" ? img.jpeg({ quality: 92, mozjpeg: true }) : type === "image/png" ? img.png({ compressionLevel: 9 }) : img.webp({ quality: 92, alphaQuality: 100 });
    const out = await img.toBuffer();
    if (out.byteLength > ORIGINAL_MAX_BYTES) return { ok: false, error: "too_large" };
    return { ok: true, bytes: new Uint8Array(out), type };
  } catch {
    return { ok: false, error: "bad_image" };
  }
}

/** The square icon from an image, a crop and a background: the same placement as the editor's (drawRect). */
export async function renderSquare(input: Uint8Array, crop: IconCrop, bg: IconBg): Promise<Uint8Array> {
  const base = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false }).rotate();
  const { data: upright, info } = await base.png().toBuffer({ resolveWithObject: true });
  const r = drawRect(crop, info.width, info.height, ICON_SIZE);
  const dw = Math.max(1, Math.round(r.width));
  const dh = Math.max(1, Math.round(r.height));
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  // The visible part of the scaled image, and where it lands in the square.
  const left = Math.max(0, -x);
  const top = Math.max(0, -y);
  const width = Math.min(dw, ICON_SIZE - x) - left;
  const height = Math.min(dh, ICON_SIZE - y) - top;
  const [rr, gg, bb] = bg === "transparent" ? [0, 0, 0] : hexToRgb(bg);
  const canvas = sharp({ create: { width: ICON_SIZE, height: ICON_SIZE, channels: 4, background: { r: rr, g: gg, b: bb, alpha: bg === "transparent" ? 0 : 1 } } });
  const layers = [];
  if (width > 0 && height > 0) {
    const piece = await sharp(upright).resize(dw, dh, { fit: "fill" }).extract({ left, top, width, height }).png().toBuffer();
    layers.push({ input: piece, left: Math.max(0, x), top: Math.max(0, y) });
  }
  return new Uint8Array(await canvas.composite(layers).webp({ quality: 90, alphaQuality: 100 }).toBuffer());
}

/**
 * A stored logo from before 0076 (no background chosen) as the square icon "Redigera ikon" would
 * open it on: the background from its own pixels (`suggestBg`: white behind dark artwork on
 * transparency, near-black behind light, a flat edge colour or none for opaque images) and the
 * crop from `backfillCrop`: a near-square artwork fills the square, a wider or taller one (a
 * wordmark) is kept whole.
 */
export async function legacyIcon(input: Uint8Array): Promise<{ icon: Uint8Array; original: Normalized; crop: IconCrop; bg: IconBg } | null> {
  try {
    const meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    const w = meta.autoOrient?.width ?? meta.width;
    const h = meta.autoOrient?.height ?? meta.height;
    if (!w || !h) return null;
    const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize(64, 64, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bg = suggestBg(data, info.width, info.height);
    const crop = backfillCrop(w, h, contentBox(data, info.width, info.height));
    return { icon: await renderSquare(input, crop, bg), original: await normalizeOriginal(input), crop, bg };
  } catch {
    return null;
  }
}
