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
 * A goal suggestion (0095): body `{ action: "add" | "dismiss" }`. "add" makes it a goal of the
 * tier the admin sees (accept_goal_suggestion); "dismiss" ("Inte nu") hides it for good. Admins who
 * can see the suggestion's meeting only; the functions check both themselves too.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; suggestionId: string }> }) {
  const t = apiT(request);
  const { id, suggestionId } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  if (!isUuid(suggestionId)) return fail("not_found", 404, t("api.suggestionNotFound"));

  const role = await myRole(db, id);
  if (!role) return fail("not_found", 404, t("api.orgNotFound"));
  if (role !== "admin") return fail("forbidden", 403, t("api.goalsAdminsOnly"));

  const body = (await request.json().catch(() => null)) as { action?: unknown } | null;
  const action = body?.action;
  if (action !== "add" && action !== "dismiss") return fail("bad_request", 400, t("api.generic"));

  // The suggestion must be this org's (RLS: an admin who can see its meeting).
  const { data: row, error: readError } = await db.from("goal_suggestions").select("id, state").eq("id", suggestionId).eq("org_id", id).maybeSingle();
  if (readError) {
    console.error(`goals: suggestion: ${readError.code ?? readError.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  // Decided already (another admin, another tab): nothing to do.
  if (!row || (row as { state: string }).state !== "open") return fail("not_found", 404, t("api.suggestionNotFound"));

  if (action === "dismiss") {
    const { error } = await db.rpc("dismiss_goal_suggestion", { p_suggestion_id: suggestionId });
    if (error) {
      if (error.code === "42501") return fail("forbidden", 403, t("api.goalsAdminsOnly"));
      console.error(`goals: dismiss: ${error.code ?? error.message}`.slice(0, 200));
      return fail("error", 500, t("api.generic"));
    }
    return NextResponse.json({ ok: true }, { headers: noStore });
  }

  const { data, error } = await db.rpc("accept_goal_suggestion", { p_suggestion_id: suggestionId });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.goalsAdminsOnly"));
    if (error.code === "22023") return fail("not_found", 404, t("api.suggestionNotFound"));
    console.error(`goals: accept: ${error.code ?? error.message}`.slice(0, 200));
    return fail("save_failed", 500, t("api.goalsSaveFailed"));
  }
  if (!data) return fail("full", 409, t("api.goalsFull"));
  return NextResponse.json({ ok: true, goalId: data }, { headers: noStore });
}
