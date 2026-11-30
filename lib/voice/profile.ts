import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// Röster: the signed-in user's own voice profile, through their own session (0081's RPCs): whether
// they are enrolled and since when. Never the voiceprint.

export interface MyVoice {
  enrolled: boolean;
  createdAt: string | null;
}

/** null: it could not be read (the section says so instead of guessing). */
export async function loadMyVoice(db: SupabaseClient): Promise<MyVoice | null> {
  const { data, error } = await db.rpc("my_voice_profile");
  if (error) {
    console.error(`my voice: ${error.message}`.slice(0, 200));
    return null;
  }
  const row = (Array.isArray(data) ? data[0] : data) as { enrolled?: boolean; created_at?: string | null } | undefined;
  return { enrolled: Boolean(row?.enrolled), createdAt: row?.created_at ?? null };
}

/** "Ta bort min röst": the user's own row, at once. */
export async function deleteMyVoice(db: SupabaseClient): Promise<boolean> {
  const { error } = await db.rpc("delete_my_voice_profile");
  if (error) {
    console.error(`delete my voice: ${error.message}`.slice(0, 200));
    return false;
  }
  return true;
}

/** How many of a förening's members have enrolled (members only; null otherwise or on error). */
export async function orgVoiceCount(db: SupabaseClient, orgId: string): Promise<number | null> {
  const { data, error } = await db.rpc("org_voice_count", { p_org_id: orgId });
  if (error) return null;
  return typeof data === "number" ? data : null;
}
