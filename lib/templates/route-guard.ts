import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { apiT } from "@/lib/i18n/api";
import type { Translator } from "@/lib/i18n/translator";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { TEMPLATE_BUCKET } from "./file";

// Shared by the template routes (app/api/orgs/[id]/templates): the admin check, the hourly limit
// and removing a kept file. Database calls run as the signed-in admin (RLS and the 0093 functions
// check again); only storage writes and deletes use the service role, after the admin check.

export const noStore = { "cache-control": "no-store" };
export const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/** The signed-in admin's client, or the refusal (401, 404 for a non-member, 403 for a member). */
export async function templateAdminGuard(request: NextRequest, orgId: string): Promise<{ db: SupabaseClient; userId: string } | { response: NextResponse }> {
  const t = apiT(request);
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { response: fail("unauthenticated", 401, t("api.unauthenticated")) };
  if (!isUuid(orgId)) return { response: fail("not_found", 404, t("api.orgNotFound")) };
  const role = await myRole(db, orgId);
  if (!role) return { response: fail("not_found", 404, t("api.orgNotFound")) };
  if (role !== "admin") return { response: fail("forbidden", 403, t("api.templateAdminsOnly")) };
  return { db, userId: user.id };
}

/** The org's hourly upload limit (0074's claims: 30 starts, 200 reads an hour). Null to go on. */
export async function claimTemplateStep(db: SupabaseClient, orgId: string, kind: "start" | "parse", t: Translator): Promise<NextResponse | null> {
  const { data, error } = await db.rpc("claim_protocol_upload", { p_org_id: orgId, p_kind: kind });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.templateAdminsOnly"));
    console.error(`templates: claim: ${error.code ?? error.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  return data === true ? null : fail("rate_limited", 429, t("api.uploadRateLimited"));
}

/** Removes a kept file (service role: nobody signed in may delete in the bucket); the cron sweeps any removal that failed. */
export async function removeTemplateFile(key: string): Promise<void> {
  const { error } = await supabaseAdmin().storage.from(TEMPLATE_BUCKET).remove([key]);
  if (error) console.error(`templates: remove: ${error.message}`.slice(0, 200));
}
