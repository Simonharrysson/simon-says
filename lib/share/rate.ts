import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Share-link lookups per IP (0094), counted in the proxy before /p/<token> renders, so a refusal is
// a real 429 (a page can't set that status). Fixed one-minute windows through the existing counter
// (mcp_rate_take, 0060, service role only). No "server-only" import: the proxy loads this.

/** Lookups per IP and minute: plenty for people opening a link, nothing for guessing tokens. */
export const LOOKUPS_PER_MINUTE = 60;

/** The path that shows "too many tries" (the proxy rewrites to it with status 429). */
export const SLOW_PATH = "/p/vanta";

/** The token-ish segment of a share link's path, or null (not /p/<x>, or the slow page itself). */
export function sharePathToken(pathname: string): string | null {
  const m = /^\/p\/([^/]+)\/?$/.exec(pathname);
  return m && `/p/${m[1]}` !== SLOW_PATH ? m[1] : null;
}

/** The caller's IP as the platform gives it (Vercel sets x-forwarded-for; the first entry is the client). */
export function clientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "unknown";
}

let cached: SupabaseClient | undefined;
const serviceClient = (url: string, key: string) => (cached ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));

/** May this IP look up one more token now? `db`: a service-role client (default: from the env values). */
export async function mayLookUp(ip: string, db: SupabaseClient | { url: string; serviceKey: string }): Promise<boolean> {
  const client = "rpc" in db ? db : serviceClient(db.url, db.serviceKey);
  const { data, error } = await client.rpc("mcp_rate_take", { p_key: `share:${ip}`.slice(0, 200), p_limit: LOOKUPS_PER_MINUTE, p_seconds: 60 });
  if (error) throw new Error(`share: rate: ${error.message}`);
  return data === true;
}
