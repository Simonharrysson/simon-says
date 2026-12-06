import "server-only";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashToken, validChallenge, verifyPkce } from "@/lib/mcp/oauth";

// Sign-in for the Mac app (0103, docs/superpowers/plans/2026-12-06-desktop-app.md phase 1).
// Google refuses embedded web views, so the app opens the system browser at /appen/logga-in with
// the SHA-256 challenge of a verifier only the app holds. The signed-in person confirms there; the
// site mints a one-time code bound to that user and challenge (POST /api/desktop/auth/code) and
// hands it to the app as simonsays://auth?code=…. The app posts code + verifier to
// /api/desktop/auth/redeem inside its own window, so the session cookies land in the app's jar.
// A deep link alone is useless: redeeming needs the verifier. Codes and verifiers are never logged.

/** A code lives at most this long (the table refuses longer). */
export const DESKTOP_CODE_TTL_S = 120;

/** The app's deep link scheme (desktop/package.json registers it). */
export const DESKTOP_SCHEME = "simonsays";

/**
 * The header the app sends with the redeem POST. A cross-site form can't set a header and a
 * cross-site fetch with one needs a CORS preflight we never answer, so its presence proves the
 * request came from the app (or the site itself), not from another page signing someone in.
 */
export const DESKTOP_APP_HEADER = "x-simon-says-app";

/** Mints per user and per IP (fixed windows, mcp_rate_take). Plenty for retries, nothing for floods. */
export const MINT_LIMIT = { perUser: 10, perIp: 30, seconds: 600 } as const;
/** Redeem attempts per IP and minute: a code is 256 bits, so this only stops noise. */
export const REDEEM_LIMIT = { perIp: 20, seconds: 60 } as const;

const CODE_PREFIX = "ssd_";

export function newDesktopCode(): string {
  return `${CODE_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** A code by its shape only (cheap check before any lookup). */
export function looksLikeDesktopCode(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(CODE_PREFIX) && /^[A-Za-z0-9_-]{43}$/.test(value.slice(CODE_PREFIX.length));
}

export { validChallenge };

/** The deep link the browser opens to hand a code to the app. */
export function desktopLink(code: string): string {
  return `${DESKTOP_SCHEME}://auth?code=${encodeURIComponent(code)}`;
}

/** One hit on `key`; false when over `limit` in the current window. */
export async function rateTake(admin: SupabaseClient, key: string, limit: number, seconds: number): Promise<boolean> {
  const { data, error } = await admin.rpc("mcp_rate_take", { p_key: key.slice(0, 200), p_limit: limit, p_seconds: seconds });
  if (error) throw new Error(`desktop: rate: ${error.message}`);
  return data === true;
}

/** Stores a fresh code for `userId` bound to `challenge` and returns it (the only time it exists in clear). */
export async function mintDesktopCode(admin: SupabaseClient, userId: string, challenge: string, now: Date = new Date()): Promise<string> {
  if (!validChallenge(challenge)) throw new Error("desktop: bad challenge");
  // Best effort: expired codes are useless either way.
  await admin.rpc("desktop_auth_codes_sweep").then(
    () => undefined,
    () => undefined,
  );
  const code = newDesktopCode();
  const { error } = await admin.from("desktop_auth_codes").insert({
    code_hash: hashToken(code),
    user_id: userId,
    code_challenge: challenge,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + DESKTOP_CODE_TTL_S * 1000).toISOString(),
  });
  if (error) throw new Error(`desktop: mint: ${error.message}`);
  return code;
}

export type RedeemResult = { ok: true; userId: string } | { ok: false; reason: "unknown" | "expired" | "verifier" };

/**
 * Spends `code` (gone after this call whatever the outcome: a wrong verifier burns it too, so it
 * can't be guessed at) and checks it: not expired, and `verifier` hashes to its challenge.
 */
export async function redeemDesktopCode(admin: SupabaseClient, code: string, verifier: string, now: Date = new Date()): Promise<RedeemResult> {
  const { data, error } = await admin.from("desktop_auth_codes").delete().eq("code_hash", hashToken(code)).select("user_id, code_challenge, expires_at");
  if (error) throw new Error(`desktop: redeem: ${error.message}`);
  const row = (data as { user_id: string; code_challenge: string; expires_at: string }[] | null)?.[0];
  if (!row) return { ok: false, reason: "unknown" };
  if (new Date(row.expires_at).getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (!verifyPkce(verifier, row.code_challenge)) return { ok: false, reason: "verifier" };
  return { ok: true, userId: row.user_id };
}
