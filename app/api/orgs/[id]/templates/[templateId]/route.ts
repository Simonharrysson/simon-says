import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { apiT } from "@/lib/i18n/api";
import { TEMPLATE_BUCKET, templateKey } from "@/lib/templates/file";
import { fail, noStore, removeTemplateFile, templateAdminGuard } from "@/lib/templates/route-guard";

export const dynamic = "force-dynamic";

/** How long the kept file's signed URL works: long enough to start the download, no longer. */
const SIGNED_URL_SECONDS = 60;

type Ctx = { params: Promise<{ id: string; templateId: string }> };

/**
 * One template (0093), admins only:
 * - GET: the kept file, as a redirect to a signed URL that works for 60 seconds (made as the
 *   admin: storage's RLS checks the read). Members never get one.
 * - PATCH `{ name }`: rename (unique among the org's live templates; never a built-in's name).
 * - DELETE: soft delete (past meetings keep their format), and the kept file removed.
 */
export async function GET(request: NextRequest, { params }: Ctx) {
  const t = apiT(request);
  const p = await params;
  const id = p.id.toLowerCase();
  const templateId = p.templateId.toLowerCase();
  const guard = await templateAdminGuard(request, id);
  if ("response" in guard) return guard.response;
  if (!isUuid(templateId)) return fail("not_found", 404, t("api.templateNotFound"));
  const { data, error } = await guard.db
    .from("format_templates")
    .select("name, file_kind")
    .eq("id", templateId)
    .eq("org_id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    console.error(`templates: file: ${error.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  const key = data?.file_kind ? templateKey(id, templateId, data.file_kind) : null;
  if (!data || !key) return fail("not_found", 404, t("api.templateNotFound"));
  // The download's name: the template's own name, letters, digits, spaces and dashes only.
  const filename = `${String(data.name).replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "mall"}.${data.file_kind}`;
  const { data: signed, error: signError } = await guard.db.storage.from(TEMPLATE_BUCKET).createSignedUrl(key, SIGNED_URL_SECONDS, { download: filename });
  if (signError || !signed) return fail("not_found", 404, t("api.templateGone"));
  return NextResponse.redirect(signed.signedUrl, { status: 303, headers: { ...noStore, "referrer-policy": "no-referrer" } });
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const t = apiT(request);
  const p = await params;
  const id = p.id.toLowerCase();
  const templateId = p.templateId.toLowerCase();
  const guard = await templateAdminGuard(request, id);
  if ("response" in guard) return guard.response;
  if (!isUuid(templateId)) return fail("not_found", 404, t("api.templateNotFound"));
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 60) return fail("bad_name", 400, t("api.templateNameBad"));
  const { error } = await guard.db.rpc("rename_format_template", { p_org_id: id, p_template_id: templateId, p_name: name });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.templateAdminsOnly"));
    if (error.code === "23505") return fail("name_taken", 409, t("api.templateNameTaken"));
    if (error.code === "23514") return fail("bad_name", 400, t("api.templateNameBad"));
    if (error.code === "P0002") return fail("not_found", 404, t("api.templateNotFound"));
    console.error(`templates: rename: ${error.code ?? error.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  return NextResponse.json({ name }, { headers: noStore });
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const t = apiT(request);
  const p = await params;
  const id = p.id.toLowerCase();
  const templateId = p.templateId.toLowerCase();
  const guard = await templateAdminGuard(request, id);
  if ("response" in guard) return guard.response;
  if (!isUuid(templateId)) return fail("not_found", 404, t("api.templateNotFound"));
  const { data, error } = await guard.db.rpc("delete_format_template", { p_org_id: id, p_template_id: templateId });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.templateAdminsOnly"));
    if (error.code === "P0002") return fail("not_found", 404, t("api.templateNotFound"));
    console.error(`templates: delete: ${error.code ?? error.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  // The name comes back from the database; it is checked again before it reaches storage.
  const kind = typeof data === "string" ? data.slice(data.lastIndexOf(".") + 1) : null;
  const key = kind ? templateKey(id, templateId, kind) : null;
  if (key && key === data) await removeTemplateFile(key);
  return NextResponse.json({ ok: true }, { headers: noStore });
}
