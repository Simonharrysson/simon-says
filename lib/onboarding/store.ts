import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isOrgPreset, type OrgPreset } from "@/lib/orgs/modules";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { finishGuide, isStepId, markStep, type GuideContext, type OnboardingState, type StepId } from "./steps";

// The org's onboarding row (0035; a Företag's steps since 0073), read and written as the signed-in
// user: members read, admins write (RLS). No row (a förening from before onboarding) → null: no card.

export async function loadOnboarding(db: SupabaseClient, orgId: string): Promise<OnboardingState | null> {
  let { data, error } = await db
    .from("org_onboarding")
    .select("done, skipped, completed_at, dismissed_at, preset")
    .eq("org_id", orgId)
    .maybeSingle();
  // Before 0073 is applied: the row without its preset (no "Vad är ni?" answer yet).
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    ({ data, error } = (await db.from("org_onboarding").select("done, skipped, completed_at, dismissed_at").eq("org_id", orgId).maybeSingle()) as unknown as { data: typeof data; error: typeof error });
  }
  if (error) {
    // Before 0035 is applied the table is missing: no onboarding, never a broken page.
    console.error(`onboarding: load: ${error.message}`.slice(0, 200));
    return null;
  }
  if (!data) return null;
  return {
    done: ((data.done as string[]) ?? []).filter(isStepId),
    skipped: ((data.skipped as string[]) ?? []).filter(isStepId),
    completedAt: (data.completed_at as string | null) ?? null,
    dismissedAt: (data.dismissed_at as string | null) ?? null,
    preset: isOrgPreset((data as { preset?: unknown }).preset) ? ((data as { preset: OrgPreset }).preset) : null,
  };
}

async function save(db: SupabaseClient, orgId: string, s: OnboardingState): Promise<boolean> {
  const { data, error } = await db
    .from("org_onboarding")
    .update({ done: s.done, skipped: s.skipped, completed_at: s.completedAt, dismissed_at: s.dismissedAt, updated_at: new Date().toISOString() })
    .eq("org_id", orgId)
    .select("org_id");
  if (error) throw new Error(`onboarding: save: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * Marks a step done or skipped (admins); `finish`: it was the guide's last step ("Klar"), so the
 * guide is finished too. Null when there is no row or the user may not.
 */
export async function recordStep(
  db: SupabaseClient,
  orgId: string,
  step: StepId,
  how: "done" | "skipped",
  ctx: GuideContext = {},
  opts: { finish?: boolean } = {},
): Promise<OnboardingState | null> {
  const current = await loadOnboarding(db, orgId);
  if (!current) return null;
  const now = new Date().toISOString();
  const marked = markStep(current, step, how, now, { ...ctx, preset: ctx.preset ?? current.preset });
  const next = opts.finish ? finishGuide(marked, now) : marked;
  return (await save(db, orgId, next)) ? next : null;
}

/** Hides the "Kom igång" card (dismissed) or shows it again (null). */
export async function setDismissed(db: SupabaseClient, orgId: string, dismissed: boolean): Promise<boolean> {
  const current = await loadOnboarding(db, orgId);
  if (!current) return false;
  return save(db, orgId, { ...current, dismissedAt: dismissed ? new Date().toISOString() : null });
}

/**
 * "Vad är ni?" (0073): what the org said it is. Only the guide's wording and defaults follow it;
 * the org's kind and who sees what never change. An org without a row (from before onboarding,
 * 0035) gets one first (service role: authenticated may not insert; the caller is its admin, as
 * the update's RLS checks again). False when the user may not.
 */
export async function setPreset(db: SupabaseClient, orgId: string, preset: OrgPreset): Promise<boolean> {
  const update = async () => {
    const { data, error } = await db
      .from("org_onboarding")
      .update({ preset, updated_at: new Date().toISOString() })
      .eq("org_id", orgId)
      .select("org_id");
    if (error) throw new Error(`onboarding: preset: ${error.message}`);
    return (data ?? []).length > 0;
  };
  if (await update()) return true;
  await ensureOnboardingRow(orgId);
  return update();
}

/** The org's onboarding row, made when missing (service role; only after an admin check). */
export async function ensureOnboardingRow(orgId: string): Promise<void> {
  const { error } = await supabaseAdmin().from("org_onboarding").upsert({ org_id: orgId }, { onConflict: "org_id", ignoreDuplicates: true });
  if (error) throw new Error(`onboarding: row: ${error.message}`);
}
