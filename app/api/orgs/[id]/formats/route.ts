import { refuseWithoutStadgar } from "@/lib/foretag/guard";
import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { DRIVE_ID } from "@/lib/agenda/candidates";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { forceLearned } from "@/lib/formats/learn";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) =>
  NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * Approve an edited format as the förening's default. Body `{ profile, folderId?, kind? }`:
 * kind "learned" (default, B1/B2) or "styrelseprotokoll" (a Styrelseprotokoll with the stadgar's
 * required items, C1). Admins only.
 * The profile comes back from the browser, so it is forced and validated again (only schema
 * keys are stored). `folderId` becomes the meeting folder only when the förening has none.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  // The stadgar module (0072): a förening that uses it, never another kind (lib/foretag/guard.ts).
  const stadgarRefusal = await refuseWithoutStadgar(id);
  if (stadgarRefusal) return stadgarRefusal;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));

  const role = await myRole(db, id);
  if (!role) return fail("not_found", 404, t("api.orgNotFound"));
  if (role !== "admin") return fail("forbidden", 403, t("api.formatAdminsOnly"));

  const body = (await request.json().catch(() => null)) as { profile?: unknown; folderId?: unknown; kind?: unknown } | null;
  const kindRaw = body?.kind ?? "learned";
  if (kindRaw !== "learned" && kindRaw !== "styrelseprotokoll") return fail("bad_request", 400, t("api.unknownFormat"));
  const profile = forceLearned(body?.profile, kindRaw);
  if (!profile) return fail("invalid_profile", 400, t("api.invalidFormat"));
  const folderId = body?.folderId ?? null;
  if (folderId !== null && (typeof folderId !== "string" || !DRIVE_ID.test(folderId))) {
    return fail("bad_request", 400, t("api.invalidFolder"));
  }

  const { data, error } = await db.rpc("set_default_format", { p_org_id: id, p_kind: kindRaw, p_profile: profile });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.formatAdminsOnly"));
    console.error(`formats: set_default_format: ${error.message}`);
    return fail("save_failed", 500, t("api.formatSaveFailed"));
  }

  // Templates (0093): a learned format joins the org's templates (the same format already there
  // moves to this row), so the start card lists it once, under one name. Saved either way.
  if (kindRaw === "learned") {
    const { error: tplError } = await db.rpc("ensure_format_template", { p_org_id: id, p_profile_id: data as string });
    if (tplError) console.error(`formats: ensure_format_template: ${tplError.code ?? tplError.message}`);
  }

  if (folderId) {
    const { error: folderError } = await db
      .from("orgs")
      .update({ meeting_folder_id: folderId })
      .eq("id", id)
      .is("meeting_folder_id", null);
    // The format is saved either way; the folder can be set on the card.
    if (folderError) console.error(`formats: meeting folder: ${folderError.message}`);
  }
  return NextResponse.json({ id: data as string }, { headers: noStore });
}
