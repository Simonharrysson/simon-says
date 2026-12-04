/**
 * Session cookie options for every Supabase server client (route handlers, server components,
 * proxy). httpOnly: JS never reads the session cookie, and no login token is ever handed to JS
 * (live updates listen anonymously on secret topics: lib/realtime/browser.ts).
 * Secure in production, so the session never travels over plain http; dev (http://localhost)
 * keeps working.
 */
export function sessionCookieOptions(nodeEnv: string | undefined = process.env.NODE_ENV) {
  return { httpOnly: true, secure: nodeEnv === "production", sameSite: "lax" as const };
}
