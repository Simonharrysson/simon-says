import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { isUuid } from "@/lib/db/ids";
import { getOrg, myRole } from "@/lib/db/orgs";
import { presetOfKind } from "@/lib/orgs/modules";
import { buildBriefs } from "@/lib/history/briefs";
import { briefOrgKind } from "@/lib/history/briefs-input";
import { briefsStale, loadBriefHistory, loadStoredBriefs, saveBriefs, todayStockholm, viewerName } from "@/lib/history/briefs-store";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// A few DB reads, then one Claude call over the history (up to ~3 min for a long one).
export const maxDuration = 300;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * Rebuilds the briefs (0083) of the caller's tier when they are missing or out of date. The
 * history is read with the caller's own client (only what they may read) and decides the tier
 * ("alla", "admins", or their own when they have "Bara jag" imports); one build per org at a time
 * and 12 per org per 24 h (claim_history_brief); one Claude call; stored for that tier with the
 * service role. → `{ ok, fresh }` (fresh: the page should refresh). Another build in progress is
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

  const now = new Date();
  let org, loaded, stored;
  try {
    org = await getOrg(db, id);
    loaded = await loadBriefHistory(db, id, user.id, now);
    stored = await loadStoredBriefs(db, id, loaded.tier);
  } catch (err) {
    console.error(`briefs: load: ${(err as Error).message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (!org) return fail("not_found", 404, t("api.orgNotFound"));
  if (!briefsStale(stored, loaded.basis, now)) return NextResponse.json({ ok: true, fresh: false }, { headers: noStore });
  if (!loaded.history.length) {
    // Nothing to read: stored as empty, no call.
    await saveBriefs(id, loaded.tier, loaded.basis, []);
    return NextResponse.json({ ok: true, fresh: true }, { headers: noStore });
  }

  const { data: claim, error: claimError } = await db.rpc("claim_history_brief", { p_org_id: id });
  if (claimError) {
    console.error(`briefs: claim: ${claimError.code ?? claimError.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (claim === "busy") return NextResponse.json({ ok: true, fresh: false }, { headers: noStore });
  if (claim !== "ok") return fail("rate_limited", 429, t("api.briefsRateLimited"));

  // "du" only in briefs that one person reads; shared tiers speak to the organisation.
  const viewer = loaded.tier.startsWith("user:") ? await viewerName(db, id, user) : null;
  const res = await buildBriefs({
    orgId: id,
    history: loaded.history,
    context: { today: todayStockholm(now), viewer, orgName: org.name ?? "", orgKind: briefOrgKind(presetOfKind((org as { kind?: string | null }).kind)) },
  });
  if (!res.ok) {
    if (res.error === "spend") return fail("spend", 503, t("api.briefsSpend"));
    return fail(res.error, 502, t("api.briefsFailed"));
  }
  if (!(await saveBriefs(id, loaded.tier, loaded.basis, res.briefs))) return fail("error", 500, t("api.generic"));
  console.info(`briefs: ${loaded.history.length} meetings → ${res.briefs.length} subjects (${loaded.tier.startsWith("user:") ? "user" : loaded.tier}), $${res.usage.usd.toFixed(3)}`);
  return NextResponse.json({ ok: true, fresh: true }, { headers: noStore });
}
