// The förening's logo (onboarding step 1, migration 0035): the whole image, never cropped, which the
// browser shrinks (longest side at most LOGO_SIZE, aspect kept, transparency kept) before upload, stored privately at `org-logos/<org id>/logo` and shown only on the
// förening page and in lists (never in the Docs). Pure helpers shared by the browser and the route.

export const LOGO_BUCKET = "org-logos";
export const LOGO_SIZE = 256;
/** The stored file's cap (the bucket refuses larger ones too). */
export const LOGO_MAX_BYTES = 1024 * 1024;
/** What the browser accepts before resizing (a phone photo is fine; it shrinks to 256 px). */
export const LOGO_MAX_INPUT_BYTES = 15 * 1024 * 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type LogoType = (typeof LOGO_TYPES)[number];

export const logoPath = (orgId: string) => `${orgId}/logo`;
export const isLogoType = (t: unknown): t is LogoType => typeof t === "string" && (LOGO_TYPES as readonly string[]).includes(t);

/**
 * The size to store a w×h image at: the whole image, aspect ratio kept, longest side at most `max`
 * (never enlarged). A wide wordmark stays wide; `OrgLogo` fits it into its square tile.
 */
export function fitWithin(w: number, h: number, max: number = LOGO_SIZE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(w, h, 1));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** The logo's URL (same origin, member-checked), versioned so a new logo is never a cached old one. */
export function logoUrl(orgId: string, updatedAt: string | null | undefined): string | null {
  if (!updatedAt) return null;
  return `/api/orgs/${orgId}/logo?v=${encodeURIComponent(Date.parse(updatedAt).toString(36))}`;
}

/**
 * The file type from its first bytes (PNG, JPEG, WebP), or null. The route trusts this, not the
 * browser's content type, so nothing else (an SVG, HTML) is ever stored or served as a logo.
 */
export function sniffImage(bytes: Uint8Array): LogoType | null {
  const b = (i: number) => bytes[i];
  if (bytes.length >= 8 && b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return "image/png";
  if (bytes.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(b(0), b(1), b(2), b(3)) === "RIFF" && String.fromCharCode(b(8), b(9), b(10), b(11)) === "WEBP") return "image/webp";
  return null;
}

/**
 * The pixel size of a PNG, WebP or JPEG from its own bytes (the route trusts these, not the
 * browser), or null when it can't be read. Used to store the logo's aspect ratio (0071).
 */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  const type = sniffImage(bytes);
  const u16be = (i: number) => (bytes[i] << 8) | bytes[i + 1];
  const u32be = (i: number) => ((bytes[i] << 24) >>> 0) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
  const u16le = (i: number) => bytes[i] | (bytes[i + 1] << 8);
  const u24le = (i: number) => bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (type === "image/png") {
    // Signature (8), IHDR length (4) and type (4), then width and height.
    if (bytes.length < 24 || String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== "IHDR") return null;
    return ok(u32be(16), u32be(20));
  }
  if (type === "image/webp") {
    if (bytes.length < 30) return null;
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") return ok(u24le(24) + 1, u24le(27) + 1);
    if (chunk === "VP8L") {
      const b = (i: number) => bytes[21 + i];
      return ok(1 + (((b(1) & 0x3f) << 8) | b(0)), 1 + (((b(3) & 0x0f) << 10) | (b(2) << 2) | ((b(1) & 0xc0) >> 6)));
    }
    if (chunk === "VP8 ") return ok(u16le(26) & 0x3fff, u16le(28) & 0x3fff);
    return null;
  }
  if (type === "image/jpeg") {
    // Walk the segments to the first start-of-frame (SOF0–SOF15, not DHT/JPG/DAC).
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return ok(u16be(i + 7), u16be(i + 5));
      i += 2 + u16be(i + 2);
    }
  }
  return null;
}

/** The widest a logo tile gets: 3:1 (a 48 px header tile is at most 144 px wide). */
export const LOGO_MAX_ASPECT = 3;
/** List rows: one fixed 2:1 slot (72×36), so every name starts at the same x with a modest gap. */
export const LOGO_LIST_ASPECT = 2;

/**
 * The tile's width for a fixed height: square for square (or tall) logos, wider for wide ones,
 * capped at `max` (3:1; list rows 2:1). Unknown aspect (logos stored before 0071) draws square.
 */
export function logoTileWidth(height: number, aspect: number | null | undefined, max: number = LOGO_MAX_ASPECT): number {
  const a = typeof aspect === "number" && Number.isFinite(aspect) ? Math.min(max, Math.max(1, aspect)) : 1;
  return Math.round(height * a);
}
