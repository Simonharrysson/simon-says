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

/**
 * Update files (dmg, zip, latest-mac.yml): the public Vercel Blob store `simonsays-desktop`, under
 * desktop/mac/. Must match FEED_URL in scripts/publish.mjs and `publish.url` in electron-builder.yml
 * (test/update-feed.test.ts checks all three).
 */
export const UPDATE_FEED_URL = "https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com/desktop/mac/";

/** The deep link scheme (Info.plist: electron-builder `protocols`). */
export const SCHEME = "simonsays";

/**
 * The test harness (e2e/desktop) launches the unpackaged app with SIMON_SAYS_E2E=1 and its own
 * data folder in SIMON_SAYS_USER_DATA (an absolute path). Never in a packaged app: a shipped build
 * ignores both, so nothing outside can move its cookies or turn off its deep links.
 */
export function testHarness(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): { userData: string } | null {
  if (isPackaged || env.SIMON_SAYS_E2E !== "1") return null;
  const userData = env.SIMON_SAYS_USER_DATA?.trim();
  if (!userData || !userData.startsWith("/")) throw new Error("SIMON_SAYS_E2E needs SIMON_SAYS_USER_DATA (an absolute path)");
  return { userData };
}
