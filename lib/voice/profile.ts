import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { VOICE_MODEL } from "./score";

// Röster: the signed-in user's own voice profile, through their own session (0081's RPCs): whether
// they are enrolled and since when. Never the voiceprint. "Enrolled" means on the current model
// (0105): an old pyannote voiceprint matches nothing and is shown as "record again" (`stale`).

export interface MyVoice {
  /** A voiceprint of the current model. */
  enrolled: boolean;
  /** A voiceprint of an earlier model only: record again. */
  stale: boolean;
  createdAt: string | null;
}

/** null: it could not be read (the section says so instead of guessing). */
export async function loadMyVoice(db: SupabaseClient): Promise<MyVoice | null> {
  const { data, error } = await db.rpc("my_voice_profile_for", { p_model: VOICE_MODEL });
  if (error) {
    console.error(`my voice: ${error.message}`.slice(0, 200));
    return null;
  }
  const row = (Array.isArray(data) ? data[0] : data) as { enrolled?: boolean; current?: boolean; created_at?: string | null } | undefined;
  const current = Boolean(row?.enrolled && row?.current);
  return { enrolled: current, stale: Boolean(row?.enrolled) && !current, createdAt: current ? (row?.created_at ?? null) : null };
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

/** How many of a förening's members have enrolled on the current model (members only; null otherwise or on error). */
export async function orgVoiceCount(db: SupabaseClient, orgId: string): Promise<number | null> {
  const { data, error } = await db.rpc("org_voice_count_for", { p_org_id: orgId, p_model: VOICE_MODEL });
  if (error) return null;
  return typeof data === "number" ? data : null;
}
