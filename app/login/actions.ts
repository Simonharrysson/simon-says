"use server";

import { redirect } from "next/navigation";
import { flagSignedOut } from "@/lib/auth/signed-out-flag";
import { GOOGLE_SCOPES } from "@/lib/google/scopes";
import { safeNextPath } from "@/lib/next-path";
import { appOrigin } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Start Google sign-in. The PKCE verifier lands in a cookie; /auth/callback finishes it and
 * returns to the form's `next` path (e.g. an invite link) when it is a safe same-site path.
 * Identity only (GOOGLE_SCOPES): no Drive, no offline access, so no refresh token is issued and
 * none is stored. Without `prompt=consent`, someone who granted Drive before is never asked again.
 */
export async function signInWithGoogle(formData?: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const origin = appOrigin();
  const next = safeNextPath(formData?.get("next")?.toString());
  const callback = next === "/" ? `${origin}/auth/callback` : `${origin}/auth/callback?next=${encodeURIComponent(next)}`;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: callback,
      scopes: GOOGLE_SCOPES.join(" "),
      // Only the account choice. Drive is asked for where it is used (USER_DRIVE_SCOPES, the org's
      // Drive account), never here.
      queryParams: { prompt: "select_account" },
    },
  });
  if (error || !data.url) redirect("/login?fel=start");
  redirect(data.url);
}

export async function signOut(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  await supabase.auth.signOut();
  await flagSignedOut(user?.id);
  redirect("/login");
}

/** Sign out and return to the same invite, so the person can pick another Google account. */
export async function switchAccount(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  await supabase.auth.signOut();
  await flagSignedOut(user?.id);
  redirect(safeNextPath(formData.get("next")?.toString()));
}
