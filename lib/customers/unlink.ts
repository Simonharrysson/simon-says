import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Brief } from "@/lib/history/types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { normName } from "./match";

// "Inte denna kund" (0086, admins): a brief subject is not this customer. Stored (customer_unlinks)
// so no rebuild links it again, and taken off the stored briefs at once (every tier of the org:
// the link itself says nothing private, it only goes away). Service role; the route checked the admin.

/** The briefs without the link `subject` → `customerId` (the rest untouched). */
export function withoutLink(briefs: Brief[], customerId: string, subject: string): Brief[] {
  const n = normName(subject);
  return briefs.map((b) => (b.customerId === customerId && normName(b.subject) === n ? { ...b, customerId: null } : b));
}

export async function unlinkSubject(orgId: string, customerId: string, subject: string, userId: string, db: SupabaseClient = supabaseAdmin()): Promise<boolean> {
  const n = normName(subject).slice(0, 80);
  if (!n) return false;
  const { error } = await db.from("customer_unlinks").upsert({ org_id: orgId, context_id: customerId, subject: n, created_by: userId }, { onConflict: "context_id,subject", ignoreDuplicates: true });
  if (error) {
    console.error(`customers: unlink: ${error.code ?? error.message}`.slice(0, 200));
    return false;
  }
  const { data } = await db.from("history_briefs").select("tier, briefs").eq("org_id", orgId);
  for (const row of (data ?? []) as { tier: string; briefs: Brief[] }[]) {
    const next = withoutLink(row.briefs ?? [], customerId, subject);
    if (next.some((b, i) => b !== row.briefs[i])) {
      const { error: e2 } = await db.from("history_briefs").update({ briefs: next }).eq("org_id", orgId).eq("tier", row.tier);
      if (e2) console.error(`customers: unlink briefs: ${e2.code ?? e2.message}`.slice(0, 200));
    }
  }
  return true;
}
