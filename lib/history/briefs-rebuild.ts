import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrg } from "@/lib/db/orgs";
import { getEnv } from "@/lib/env";
import { calendarHints } from "@/lib/customers/calendar-link";
import { hintsForTier } from "@/lib/customers/calendar-pick";
import { linkBriefCustomers } from "@/lib/customers/link";
import { orgModules } from "@/lib/orgs/modules";
import { presetOfKind } from "@/lib/orgs/modules";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { buildBriefs } from "./briefs";
import { briefOrgKind } from "./briefs-input";
import { briefsStale, loadBriefHistory, loadStoredBriefs, saveBriefs, todayStockholm, viewerName } from "./briefs-store";

// One rebuild of the viewer's briefs (0083), shared by the Kunder/Översikt open (the briefs route)
// and the end of a meeting (0086, so the latest meeting is always in them). The history is read
// with the viewer's OWN client (only what they may read) and decides the tier; the build is claimed
// by the server (claim_history_brief: one per org at a time, 4 per user and 12 per org per 24 h,
// under BRIEFS_DAILY_USD); one Claude call; each subject linked to its customer (0086) and stored
// for that tier with the service role.

export type RebuildResult =
  | { ok: true; fresh: boolean }
  | { ok: false; error: "not_found" | "error" | "spend" | "rate_limited" | "refusal" | "malformed" | "empty" };

export async function rebuildBriefs(
  db: SupabaseClient,
  orgId: string,
  user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> },
  isAdmin: boolean,
  now = new Date(),
): Promise<RebuildResult> {
  let org, loaded, stored;
  try {
    org = await getOrg(db, orgId);
    loaded = await loadBriefHistory(db, orgId, user.id, isAdmin, now);
    stored = await loadStoredBriefs(db, orgId, loaded.tier);
  } catch (err) {
    console.error(`briefs: load: ${(err as Error).message}`.slice(0, 200));
    return { ok: false, error: "error" };
  }
  if (!org) return { ok: false, error: "not_found" };
  if (!briefsStale(stored, loaded.basis, now)) return { ok: true, fresh: false };
  // 0086: the viewer's recent meetings without a customer get it from their calendar invite (a
  // guest's company domain). The invite's title and guests reach the brief only when the briefs
  // are the viewer's own ('user:' tier): never one person's calendar in shared alla/admins briefs.
  const kind = (org as { kind?: string | null }).kind;
  const own = loaded.tier.startsWith("user:");
  const { hints, linked } = kind === "privat" ? { hints: new Map<string, string>(), linked: 0 } : await calendarHints(orgId, user.id, orgModules(org as never).customers, own, now);
  if (linked > 0) {
    try {
      loaded = await loadBriefHistory(db, orgId, user.id, isAdmin, now);
    } catch (err) {
      console.error(`briefs: reload: ${(err as Error).message}`.slice(0, 200));
      return { ok: false, error: "error" };
    }
  }
  // Re-checked on the tier the briefs are stored for (it is what decides who reads them).
  const allowed = hintsForTier(loaded.tier, hints);
  const history = allowed.size ? loaded.history.map((m) => (m.id && allowed.has(m.id) ? { ...m, calendar: allowed.get(m.id)! } : m)) : loaded.history;
  if (!loaded.history.length) {
    // Nothing to read: stored as empty, no call.
    await saveBriefs(orgId, loaded.tier, loaded.basis, []);
    return { ok: true, fresh: true };
  }

  const admin = supabaseAdmin();
  const { data: claim, error: claimError } = await admin.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: user.id, p_cap_usd: getEnv().BRIEFS_DAILY_USD });
  if (claimError) {
    console.error(`briefs: claim: ${claimError.code ?? claimError.message}`.slice(0, 200));
    return { ok: false, error: "error" };
  }
  if (claim === "busy") return { ok: true, fresh: false };
  if (claim === "spend") return { ok: false, error: "spend" };
  if (typeof claim !== "string" || !/^\d+$/.test(claim)) return { ok: false, error: "rate_limited" };

  // "du" only in briefs that one person reads; shared tiers speak to the organisation.
  const viewer = loaded.tier.startsWith("user:") ? await viewerName(db, orgId, user) : null;
  const res = await buildBriefs({
    orgId,
    history,
    context: { today: todayStockholm(now), viewer, orgName: org.name ?? "", orgKind: briefOrgKind(presetOfKind((org as { kind?: string | null }).kind)) },
  });
  const usd = res.usage?.usd ?? 0;
  if (usd > 0) {
    const { error: bookError } = await admin.from("history_brief_claims").update({ usd: Number(usd.toFixed(4)) }).eq("id", Number(claim));
    if (bookError) console.error(`briefs: book: ${bookError.code ?? bookError.message}`.slice(0, 200));
  }
  if (!res.ok) return { ok: false, error: res.error === "spend" ? "spend" : res.error };
  const briefs = await linkBriefCustomers(orgId, loaded.tier, res.briefs).catch((err: Error) => {
    console.error(`briefs: customers: ${err.message}`.slice(0, 200));
    return res.briefs;
  });
  if (!(await saveBriefs(orgId, loaded.tier, loaded.basis, briefs))) return { ok: false, error: "error" };
  console.info(`briefs: ${loaded.history.length} meetings → ${briefs.length} subjects (${loaded.tier.startsWith("user:") ? "user" : loaded.tier}), $${usd.toFixed(3)}`);
  return { ok: true, fresh: true };
}
