import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) =>
  NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * Mark one goal done or not done: body `{ done: boolean }` (0095 `set_org_goal_done`, admins only,
 * the tier they see). Only a person sets it; Simon Says never infers it.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string; goalId: string }> }) {
  const t = apiT(request);
  const { id, goalId } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  if (!isUuid(goalId)) return fail("not_found", 404, t("api.goalNotFound"));

  const role = await myRole(db, id);
  if (!role) return fail("not_found", 404, t("api.orgNotFound"));
  if (role !== "admin") return fail("forbidden", 403, t("api.goalsAdminsOnly"));

  const body = (await request.json().catch(() => null)) as { done?: unknown } | null;
  if (typeof body?.done !== "boolean") return fail("bad_request", 400, t("api.generic"));

  const { data, error } = await db.rpc("set_org_goal_done", { p_org_id: id, p_goal_id: goalId, p_done: body.done });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.goalsAdminsOnly"));
    console.error(`goals: done: ${error.code ?? error.message}`.slice(0, 200));
    return fail("save_failed", 500, t("api.goalsSaveFailed"));
  }
  if (data !== true) return fail("not_found", 404, t("api.goalNotFound"));
  return NextResponse.json({ ok: true, done: body.done }, { headers: noStore });
}
