// The Mac app's download link (/ladda-ner/mac): the newest DMG named in the update feed, so a new
// release needs no code change here. The feed is electron-builder's latest-mac.yml in the public
// Vercel Blob store (desktop/electron-builder.yml `publish.url`, desktop/src/config.ts).
// The host and path are fixed here, never read from the environment or the feed: a feed that names
// any other place is refused, so the button can only ever send someone to our own store.

export const FEED_ORIGIN = "https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com";
export const FEED_PREFIX = "/desktop/mac/";
export const FEED_URL = `${FEED_ORIGIN}${FEED_PREFIX}latest-mac.yml`;

export interface MacRelease {
  version: string;
  /** The arm64 DMG, absolute, on FEED_ORIGIN under FEED_PREFIX. */
  dmgUrl: string;
}

/** Strips one pair of matching quotes from a YAML scalar. */
function scalar(raw: string): string {
  const v = raw.trim();
  return /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v;
}

/**
 * The `version` and the `files[].url` entries of a latest-mac.yml. A small line reader for the
 * flat shape electron-builder writes (no YAML dependency for one list).
 */
export function parseFeed(yml: string): { version: string | null; urls: string[] } {
  let version: string | null = null;
  const urls: string[] = [];
  for (const line of yml.split(/\r?\n/)) {
    const top = /^version:\s*(.+)$/.exec(line);
    if (top) version = scalar(top[1]);
    const file = /^\s+(?:-\s+)?url:\s*(.+)$/.exec(line);
    if (file) urls.push(scalar(file[1]));
  }
  return { version, urls };
}

/**
 * A feed entry as an absolute URL, or null unless it is an https .dmg on exactly FEED_ORIGIN,
 * under FEED_PREFIX, with no credentials, query or fragment. Relative names resolve against the
 * feed's folder, the same way electron-updater reads them.
 */
export function safeDmgUrl(entry: string): string | null {
  let url: URL;
  try {
    url = new URL(entry, `${FEED_ORIGIN}${FEED_PREFIX}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.origin !== FEED_ORIGIN) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  // The URL parser has already folded any "../" away: what is left must still be in the folder.
  if (!url.pathname.startsWith(FEED_PREFIX)) return null;
  const name = url.pathname.slice(FEED_PREFIX.length);
  if (!/^[A-Za-z0-9._-]+\.dmg$/.test(name)) return null;
  return url.href;
}

/**
 * The release to offer: the feed's arm64 DMG (the published build is Apple Silicon). Null when the
 * feed has no version or no safe arm64 DMG.
 */
export function pickMacRelease(yml: string): MacRelease | null {
  const { version, urls } = parseFeed(yml);
  if (!version) return null;
  for (const entry of urls) {
    const dmgUrl = safeDmgUrl(entry);
    if (dmgUrl && /-arm64\.dmg$/.test(dmgUrl)) return { version, dmgUrl };
  }
  return null;
}

const TTL_MS = 5 * 60 * 1000;
let cached: { release: MacRelease; at: number } | null = null;

/**
 * The newest release, read from the feed at most every 5 minutes per server instance. Only a good
 * answer is kept: a failed read is tried again on the next visit, and until then the last good
 * release (if any) is still offered.
 */
export async function latestMacRelease(fetcher: typeof fetch = fetch, now: number = Date.now()): Promise<MacRelease | null> {
  if (cached && now - cached.at < TTL_MS) return cached.release;
  try {
    const res = await fetcher(FEED_URL, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!res.ok) return cached?.release ?? null;
    const release = pickMacRelease(await res.text());
    if (!release) return cached?.release ?? null;
    cached = { release, at: now };
    return release;
  } catch {
    return cached?.release ?? null;
  }
}

/** Tests only: forget the cached release. */
export function resetMacReleaseCache(): void {
  cached = null;
}
