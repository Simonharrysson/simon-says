import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { isUuid } from "@/lib/db/ids";
import { getOrg, myRole } from "@/lib/db/orgs";
import { presetOfKind } from "@/lib/orgs/modules";
import { buildBriefs } from "@/lib/history/briefs";
import { briefsStale, loadBriefHistory, loadStoredBriefs, saveBriefs, todayStockholm, viewerName } from "@/lib/history/briefs-store";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// A few DB reads, then one Claude call over the history (up to ~3 min for a long one).
export const maxDuration = 300;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

const KIND_WORD = { forening: "förening", foretag: "företag", annat: "grupp" } as const;

/**
 * Builds the caller's briefs (0082) when theirs are missing or out of date: the history is read
 * with the caller's own client (only what they may read), claimed (claim_history_brief: one at a
 * time, 8 per 24 h), one Claude call, stored for the caller only. → `{ ok, fresh }`.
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

  const now = new Date();
  let org, viewer, loaded, stored;
  try {
    org = await getOrg(db, id);
    viewer = await viewerName(db, id, user);
    [loaded, stored] = await Promise.all([loadBriefHistory(db, id, viewer, now), loadStoredBriefs(db, id, user.id)]);
  } catch (err) {
    console.error(`briefs: load: ${(err as Error).message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (!org) return fail("not_found", 404, t("api.orgNotFound"));
  if (!briefsStale(stored, loaded.basis, now)) return NextResponse.json({ ok: true, fresh: false }, { headers: noStore });
  if (!loaded.history.length) {
    await saveBriefs(db, id, loaded.basis, []);
    return NextResponse.json({ ok: true, fresh: true }, { headers: noStore });
  }

  const { data: allowed, error: claimError } = await db.rpc("claim_history_brief", { p_org_id: id });
  if (claimError) {
    console.error(`briefs: claim: ${claimError.code ?? claimError.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (allowed !== true) return fail("rate_limited", 429, t("api.briefsRateLimited"));

  const res = await buildBriefs({
    orgId: id,
    history: loaded.history,
    context: { today: todayStockholm(now), viewer, orgName: org.name ?? "", orgKind: KIND_WORD[presetOfKind((org as { kind?: string | null }).kind)] },
  });
  if (!res.ok) {
    if (res.error === "spend") return fail("spend", 503, t("api.briefsSpend"));
    return fail(res.error, 502, t("api.briefsFailed"));
  }
  if (!(await saveBriefs(db, id, loaded.basis, res.briefs))) return fail("error", 500, t("api.generic"));
  console.info(`briefs: ${loaded.history.length} meetings → ${res.briefs.length} subjects, $${res.usage.usd.toFixed(3)}`);
  return NextResponse.json({ ok: true, fresh: true }, { headers: noStore });
}
