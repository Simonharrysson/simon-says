import { getEnv } from "@/lib/env";

/**
 * The app's public origin, from APP_URL (never from the request's Host header, which a client
 * controls). Dev: APP_URL=http://localhost:3000.
 */
export function appOrigin(appUrl: string = getEnv().APP_URL): string {
  return new URL(appUrl).origin;
}

/**
 * A request another site (or a sibling subdomain) made with the user's cookies: Sec-Fetch-Site
 * present and not same-origin, or an Origin present and not ours. A request with neither header
 * (not a browser) passes: it carries no one else's session.
 */
export function crossSite(headers: Headers, origin: string = appOrigin()): boolean {
  const site = headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return true;
  const from = headers.get("origin");
  return from !== null && from !== origin;
}
