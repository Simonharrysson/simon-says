"use server";

import { USER_DRIVE_SCOPES } from "@/lib/google/scopes";
import { safeNextPath } from "@/lib/next-path";
import { appOrigin } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * The person's own Google Drive (drive.file), asked at the moment of use: the Google Picker found
 * no Drive grant for them (sign-in asks for identity only since 2026-12-04). Google's consent for
 * USER_DRIVE_SCOPES, the signed-in user's own address as login_hint, WITHOUT include_granted_scopes
 * (the token carries drive.file only, never calendar.readonly or drive.readonly). /auth/callback
 * (`atkomst=drivefil`) checks it came back as the same user, stores the token (google_tokens,
 * encrypted) and returns to `back` with `?drivefil=ok|nej|fel|konto`.
 *
 * Returns Google's URL for the browser to open (the Picker is opened from client code), never a
 * token. `back` is reduced to a safe same-site path (no open redirect).
 */
export async function startDriveConsent(back: string): Promise<{ url: string } | { url: null }> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { url: null };
  const next = safeNextPath(withoutResult(safeNextPath(typeof back === "string" ? back : "/")));
  // "/" would make the callback treat it as a plain sign-in: the start page then.
  const target = next === "/" ? "/orgs" : next;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${appOrigin()}/auth/callback?next=${encodeURIComponent(target)}&atkomst=drivefil`,
      scopes: USER_DRIVE_SCOPES.join(" "),
      queryParams: {
        access_type: "offline",
        // consent: Google returns a refresh token only on a consent.
        prompt: "consent",
        ...(user.email ? { login_hint: user.email } : {}),
      },
    },
  });
  if (error || !data.url) {
    console.error("drive consent: start failed", error?.message);
    return { url: null };
  }
  return { url: data.url };
}

/** The page without an earlier consent's answer (`drivefil=…`), so it never piles up. */
function withoutResult(path: string): string {
  const hash = path.indexOf("#");
  const base = hash === -1 ? path : path.slice(0, hash);
  const frag = hash === -1 ? "" : path.slice(hash);
  const q = base.indexOf("?");
  if (q === -1) return path;
  const params = new URLSearchParams(base.slice(q + 1));
  params.delete("drivefil");
  const rest = params.toString();
  return `${base.slice(0, q)}${rest ? `?${rest}` : ""}${frag}`;
}
