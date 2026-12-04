import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";

// /auth/callback: Supabase's code exchange can't be told the expected user in advance, so a
// consent that comes back as another Google account may have just created a user here.

/** Rows that make a user someone's real account here: any one of them, and it is never deleted. */
const USER_ROWS: [table: string, column: string][] = [
  ["org_members", "user_id"],
  ["org_creations", "user_id"],
  ["orgs", "created_by"],
  ["meetings", "started_by"],
  ["people", "member_user_id"],
  ["user_settings", "user_id"],
  ["email_preferences", "user_id"],
  ["google_tokens", "user_id"],
  ["google_calendar_tokens", "user_id"],
  ["google_import_tokens", "user_id"],
  ["mcp_grants", "user_id"],
];

/**
 * A user the consent's code exchange created for another Google account: deleted with the service
 * role, but ONLY when all of these hold (else nothing is deleted; the caller restores the session):
 * created during this request (`created_at` >= its start, no margin), this exchange its first and
 * only sign-in (`last_sign_in_at` within 1 s of `created_at`), and no rows of it anywhere in the app
 * (read right before deleting). Best effort; logs ids only.
 */
export async function removeStrayUser(user: { id: string; created_at?: string; last_sign_in_at?: string | null }, startedAt: number): Promise<boolean> {
  const created = Date.parse(user.created_at ?? "");
  const signedIn = Date.parse(user.last_sign_in_at ?? "");
  if (!Number.isFinite(created) || created < startedAt) return false;
  if (!Number.isFinite(signedIn) || Math.abs(signedIn - created) > 1_000) return false;
  try {
    const admin = supabaseAdmin();
    for (const [table, column] of USER_ROWS) {
      const { count, error } = await admin.from(table).select(column, { count: "exact", head: true }).eq(column, user.id);
      // Unsure is a no: never delete on a failed read.
      if (error || count === null || count > 0) {
        if (error) console.warn(`auth callback: stray check ${table} failed for ${user.id}; not deleted`);
        return false;
      }
    }
    const { error } = await admin.auth.admin.deleteUser(user.id);
    if (error) throw error;
    console.info(`auth callback: removed the user ${user.id} the consent created`);
    return true;
  } catch (err) {
    console.error(`auth callback: removing the stray user ${user.id} failed`, (err as Error)?.message);
    return false;
  }
}
