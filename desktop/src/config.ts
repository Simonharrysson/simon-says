// Where the app's UI lives. Everything the window shows is the web app on this origin.
// SIMON_SAYS_URL overrides it for local development (e.g. http://localhost:3000).

export const DEFAULT_URL = "https://simonsays.harrysson.co";

/** The site's origin (scheme + host + port), from SIMON_SAYS_URL or the default. */
export function siteOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.SIMON_SAYS_URL?.trim() || DEFAULT_URL;
  const url = new URL(raw);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"))) {
    throw new Error("SIMON_SAYS_URL must be https (or http on localhost)");
  }
  return url.origin;
}

/** Update files (dmg, zip, latest-mac.yml): the public `desktop` bucket (migration 0103). */
export const UPDATE_FEED_URL = "https://orvdeynkpfcujocrjgud.supabase.co/storage/v1/object/public/desktop/";

/** The deep link scheme (Info.plist: electron-builder `protocols`). */
export const SCHEME = "simonsays";
