import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// The customer routes' common check (0085): signed in, a member, and the customer readable by the
// viewer (RLS on contexts: a private customer only by its own admin). Writes then go through the
// service role, so this check is what decides.

export type CustomerAccess =
  | { ok: true; db: SupabaseClient; user: User; role: "admin" | "member"; customer: { id: string; name: string; website: string | null; domain: string | null; logo_at: string | null } }
  | { ok: false; status: 401 | 404 };

export async function customerAccess(orgId: string, customerId: string): Promise<CustomerAccess> {
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { ok: false, status: 401 };
  if (!isUuid(orgId) || !isUuid(customerId)) return { ok: false, status: 404 };
  const role = await myRole(db, orgId);
  if (!role) return { ok: false, status: 404 };
  const { data } = await db.from("contexts").select("id, name, website, domain, logo_at").eq("id", customerId).eq("org_id", orgId).maybeSingle();
  if (!data) return { ok: false, status: 404 };
  return { ok: true, db, user, role, customer: data as { id: string; name: string; website: string | null; domain: string | null; logo_at: string | null } };
}
