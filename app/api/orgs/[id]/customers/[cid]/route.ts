import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { refreshCustomerLogo } from "@/lib/customers/logos";
import { customerAccess } from "@/lib/customers/route-kit";
import { hostOf } from "@/lib/history/briefs-input";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// The icon fetch: a few requests of at most 5 s each.
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * "Webbplats" (0086, admins): the customer's own site as a host name, or empty to clear it. A new
 * site fetches its icon at once (lib/customers/site-icon.ts, never a logo service) unless an admin
 * uploaded one. Body `{ website }`. → `{ website, logoAt }`.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string; cid: string }> }) {
  const t = apiT(request);
  const { id, cid } = await params;
  const access = await customerAccess(id, cid);
  if (!access.ok) return access.status === 401 ? fail("unauthenticated", 401, t("api.unauthenticated")) : fail("not_found", 404, t("api.customerNotFound"));
  if (access.role !== "admin") return fail("forbidden", 403, t("api.customerAdminsOnly"));
  const body = (await request.json().catch(() => null)) as { website?: unknown } | null;
  const raw = typeof body?.website === "string" ? body.website.trim() : null;
  if (raw === null || raw.length > 300) return fail("bad_request", 400, t("api.customerWebsite"));
  const website = raw ? hostOf(raw) : null;
  if (raw && !website) return fail("bad_website", 400, t("api.customerWebsite"));
  const changed = website !== access.customer.website;
  const { error } = await supabaseAdmin()
    .from("contexts")
    .update({ website, ...(changed ? { logo_tried_at: null } : {}) })
    .eq("id", cid)
    .eq("org_id", id);
  if (error) {
    console.error(`customers: website: ${error.code ?? error.message}`.slice(0, 200));
    return fail("save_failed", 500, t("api.customerSaveFailed"));
  }
  let logoAt = access.customer.logo_at;
  if (website && changed && !logoAt) logoAt = await refreshCustomerLogo(id, cid, website);
  return NextResponse.json({ website, logoAt }, { headers: noStore });
}
