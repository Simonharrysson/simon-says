import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { rebuildBriefs } from "@/lib/history/briefs-rebuild";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// A few DB reads, then one Claude call over the history (up to ~3 min for a long one).
export const maxDuration = 300;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * Rebuilds the briefs (0083) of the caller's tier when they are missing or out of date
 * (lib/history/briefs-rebuild.ts: read as the caller, claimed, one Claude call, each subject linked
 * to its customer (0086), stored for that tier with the service role). → `{ ok, fresh }` (fresh: the page should refresh). Another build in progress is
 * not an error: `{ ok: true, fresh: false }`.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  const role = await myRole(db, id);
  if (!role) return fail("not_found", 404, t("api.orgNotFound"));

  const res = await rebuildBriefs(db, id, user, role === "admin");
  if (res.ok) return NextResponse.json({ ok: true, fresh: res.fresh }, { headers: noStore });
  if (res.error === "not_found") return fail("not_found", 404, t("api.orgNotFound"));
  if (res.error === "spend") return fail("spend", 503, t("api.briefsSpend"));
  if (res.error === "rate_limited") return fail("rate_limited", 429, t("api.briefsRateLimited"));
  if (res.error === "error") return fail("error", 500, t("api.generic"));
  return fail(res.error, 502, t("api.briefsFailed"));
}
