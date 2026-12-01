import sharp from "sharp";
import { checkUrl, safeFetch, type SafeFetchOptions } from "@/lib/website/fetch";
import { decodeEntities, decodeHtml } from "@/lib/website/html";

// A customer's icon from the customer's OWN website (0086), never from a logo service. Every URL
// (the first, each redirect hop, an icon the page links to) must be on the customer's own site:
// the same registrable domain (siteOf) as its website; anything else stops the fetch. Tried in
// order: /apple-touch-icon.png, the icons the start page names (<link rel="icon" …>, largest
// first), /favicon.ico. Every request goes through safeFetch (lib/website/fetch.ts: https only,
// the default port, every resolved address public and the connection pinned to it, each redirect
// hop checked the same way, 5 s and a size cap per request). What comes back must sniff as PNG,
// JPEG, WebP, GIF or an ICO holding a PNG; SVG is never read. It is decoded under a pixel limit,
// must be at least MIN_SIDE px, and is re-encoded as a SIZE×SIZE PNG (nothing else is kept).

export const ICON_SIZE = 128;
export const MIN_SIDE = 32;
export const ICON_MAX_BYTES = 512 * 1024;
const PAGE_MAX_BYTES = 512 * 1024;
const MAX_INPUT_PIXELS = 4_000_000;
/** At most this many requests per customer (the start page counts). */
const MAX_REQUESTS = 5;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/x-icon", "image/vnd.microsoft.icon", "image/ico", "image/icon", "application/octet-stream"];

export type IconFailure = "no_icon" | "bad_host";
export type IconResult = { ok: true; png: Uint8Array; from: string } | { ok: false; reason: IconFailure };

type Net = Pick<SafeFetchOptions, "resolve" | "transport" | "e2eRoot" | "signal">;

/** Second-level labels under which a site is one label further left (bergvik.co.uk). */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "or", "ne", "go"]);

/**
 * The registrable domain (eTLD+1) of a host: "www.shop.bergvik.se" → "bergvik.se",
 * "cdn.bergvik.co.uk" → "bergvik.co.uk". Conservative: a two-letter country code with a known
 * second level keeps three labels. IP addresses and single labels: null (never a site).
 */
export function siteOf(host: string): string | null {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(h) || /^[\d.]+$/.test(h)) return null;
  const labels = h.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const n = labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-n).join(".");
}

/** Is `host` on the same site (registrable domain) as `own`? */
export const sameSite = (host: string, own: string) => {
  const a = siteOf(host);
  return a !== null && a === siteOf(own);
};

type Raster = "png" | "jpeg" | "webp" | "gif";

/** The image kind from its first bytes; "ico" for a Windows icon; null for anything else (SVG, HTML…). */
export function sniffIcon(b: Uint8Array): Raster | "ico" | null {
  const at = (i: number) => b[i];
  if (b.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "png";
  if (b.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "jpeg";
  if (b.length >= 12 && String.fromCharCode(at(0), at(1), at(2), at(3)) === "RIFF" && String.fromCharCode(at(8), at(9), at(10), at(11)) === "WEBP") return "webp";
  if (b.length >= 6 && String.fromCharCode(at(0), at(1), at(2), at(3)) === "GIF8") return "gif";
  if (b.length >= 6 && at(0) === 0 && at(1) === 0 && at(2) === 1 && at(3) === 0 && at(4) + at(5) * 256 > 0) return "ico";
  return null;
}

/**
 * The largest PNG inside an ICO file, or null (BMP-only icons: sharp can't read them, and an
 * old 16 px BMP favicon is too small anyway). Every offset is bounds-checked.
 */
export function pngFromIco(b: Uint8Array): Uint8Array | null {
  if (sniffIcon(b) !== "ico") return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = Math.min(view.getUint16(4, true), 64);
  let best: { side: number; data: Uint8Array } | null = null;
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    if (e + 16 > b.length) break;
    const side = b[e] || 256;
    const size = view.getUint32(e + 8, true);
    const offset = view.getUint32(e + 12, true);
    if (size < 8 || offset >= b.length || offset + size > b.length) continue;
    const data = b.subarray(offset, offset + size);
    if (sniffIcon(data) !== "png") continue;
    if (!best || side > best.side) best = { side, data };
  }
  return best?.data ?? null;
}

/** The icons a page names in <link rel="…icon…" href> (no SVG, no data:), largest declared size first. */
export function iconLinks(html: string, base: URL, site: string = base.hostname): URL[] {
  const head = html.slice(0, 100_000);
  const out: { url: URL; side: number }[] = [];
  for (const tag of head.match(/<link\b[^>]{0,1000}>/gi) ?? []) {
    const attr = (name: string) => {
      const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
      return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
    };
    const rel = (attr("rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.some((r) => r === "icon" || r === "apple-touch-icon" || r === "apple-touch-icon-precomposed")) continue;
    const href = attr("href");
    const type = (attr("type") ?? "").toLowerCase();
    if (!href || /^data:/i.test(href) || type.includes("svg") || /\.svg(?:[?#]|$)/i.test(href)) continue;
    const url = checkUrl(href, base);
    // Only the customer's own site: an icon on a CDN or another domain is never fetched.
    if (!url || !sameSite(url.hostname, site)) continue;
    const side = Math.max(0, ...(attr("sizes") ?? "").split(/\s+/).map((s) => Number(/^(\d+)x\d+$/i.exec(s)?.[1] ?? 0)));
    out.push({ url, side: rel.includes("apple-touch-icon") && !side ? 180 : side });
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.side - a.side)
    .map((x) => x.url)
    .filter((u) => (seen.has(u.href) ? false : (seen.add(u.href), true)))
    .slice(0, 3);
}

/** Fetched bytes → a SIZE×SIZE PNG, or null (not an accepted image, too small, undecodable). */
export async function iconPng(bytes: Uint8Array): Promise<Uint8Array | null> {
  let data: Uint8Array | null = bytes;
  const kind = sniffIcon(bytes);
  if (!kind) return null;
  if (kind === "ico") data = pngFromIco(bytes);
  if (!data) return null;
  try {
    const img = sharp(data, { limitInputPixels: MAX_INPUT_PIXELS, animated: false, failOn: "error" });
    const meta = await img.metadata();
    if (!meta.width || !meta.height || Math.min(meta.width, meta.height) < MIN_SIDE) return null;
    const out = await img
      .resize(ICON_SIZE, ICON_SIZE, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

/** The customer's icon from `host` (a bare host name, e.g. "bergvik.se"). Never throws. */
export async function fetchSiteIcon(host: string, net: Net = {}): Promise<IconResult> {
  const origin = checkUrl(`https://${host}/`);
  if (!origin || origin.pathname !== "/" || origin.search || !siteOf(origin.hostname)) return { ok: false, reason: "bad_host" };
  const own = { ...net, allowHost: (h: string) => sameSite(h, origin.hostname) };
  let requests = 0;
  const image = async (url: URL): Promise<Uint8Array | null> => {
    if (requests++ >= MAX_REQUESTS) return null;
    const r = await safeFetch(url, { ...own, accept: IMAGE_TYPES, maxBytes: ICON_MAX_BYTES });
    return r.ok ? iconPng(r.bytes) : null;
  };
  const tried = new Set<string>();
  const attempt = async (url: URL) => {
    if (tried.has(url.href)) return null;
    tried.add(url.href);
    const png = await image(url);
    return png ? { ok: true as const, png, from: url.href } : null;
  };

  const touch = await attempt(new URL("/apple-touch-icon.png", origin));
  if (touch) return touch;
  if (requests < MAX_REQUESTS) {
    requests++;
    const page = await safeFetch(origin, { ...own, accept: ["text/html", "application/xhtml+xml"], maxBytes: PAGE_MAX_BYTES });
    if (page.ok) {
      for (const link of iconLinks(decodeHtml(page.bytes, page.charset), page.url, origin.hostname)) {
        const got = await attempt(link);
        if (got) return got;
      }
    }
  }
  const ico = await attempt(new URL("/favicon.ico", origin));
  return ico ?? { ok: false, reason: "no_icon" };
}
