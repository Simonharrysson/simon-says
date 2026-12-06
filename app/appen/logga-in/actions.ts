"use server";

import { redirect } from "next/navigation";
import { safeNextPath } from "@/lib/next-path";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * "Byt konto" on the app's confirm page: signs out this browser only (scope "local"), never the
 * Mac app or other devices, and comes back to the same confirm page to sign in as someone else.
 */
export async function switchAccountHere(formData: FormData): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect(safeNextPath(formData.get("next")?.toString()));
}
