"use server";

import { redirect } from "next/navigation";
import { flagSignedOut } from "@/lib/auth/signed-out-flag";
import { safeNextPath } from "@/lib/next-path";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * "Byt konto" on the app's confirm page: signs out this browser only (scope "local"), never the
 * Mac app or other devices, and comes back to the same confirm page to sign in as someone else.
 */
export async function switchAccountHere(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  await supabase.auth.signOut({ scope: "local" });
  await flagSignedOut(user?.id);
  redirect(safeNextPath(formData.get("next")?.toString()));
}
