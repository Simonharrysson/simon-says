import "server-only";
import sharp from "sharp";
import { LOGO_MAX_BYTES, sniffImage, type LogoType } from "./logo";
import { ICON_SIZE, ORIGINAL_MAX_BYTES, ORIGINAL_MAX_SIDE, defaultCrop, hexToRgb, inkStats, suggestBg, type IconBg, type IconCrop } from "./icon";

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

/**
 * A stored logo from before 0076 (no background chosen): the square icon it becomes, with the
 * background picked from its own pixels (`suggestBg`: white behind dark artwork on transparency,
 * near-black behind light, a flat edge colour or none for opaque images) and the first crop
 * (whole, never cut: only an opaque square-ish photo with no flat edge fills the square by cover).
 */
export async function legacyIcon(input: Uint8Array): Promise<{ icon: Uint8Array; original: Normalized; crop: IconCrop; bg: IconBg } | null> {
  try {
    const img = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, animated: false }).rotate();
    const meta = await img.metadata();
    const w = meta.autoOrient?.width ?? meta.width;
    const h = meta.autoOrient?.height ?? meta.height;
    if (!w || !h) return null;
    const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).rotate().resize(64, 64, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bg = suggestBg(data, info.width, info.height);
    // Shown as it is (whole, on its own background): nobody chose a crop. Only an opaque,
    // roughly square image with no flat edge to extend (a photo) fills the square by cover.
    const opaque = !inkStats(data).transparent;
    const cover = defaultCrop(w, h);
    const crop = opaque && bg === "transparent" && cover.zoom > 1 ? cover : { cx: 0.5, cy: 0.5, zoom: 1 };
    const fill = bg === "transparent" ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: hexToRgb(bg)[0], g: hexToRgb(bg)[1], b: hexToRgb(bg)[2], alpha: 1 };
    const out = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(ICON_SIZE, ICON_SIZE, { fit: crop.zoom > 1 ? "cover" : "contain", background: fill })
      .flatten(bg === "transparent" ? false : { background: fill })
      .webp({ quality: 90, alphaQuality: 100 })
      .toBuffer();
    return { icon: new Uint8Array(out), original: await normalizeOriginal(input), crop, bg };
  } catch {
    return null;
  }
}
