import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { proposeFormat } from "@/lib/formats/learn";
import { UPLOADED_TEMPLATE_NOTE } from "@/lib/formats/learn-prompt";
import { firstNames } from "@/lib/formats/structure";
import { getOrg } from "@/lib/db/orgs";
import { apiT } from "@/lib/i18n/api";
import { startsDocless } from "@/lib/orgs/doc-mode";
import { claimedTemplateKind, MAX_TEMPLATE_BYTES, sniffTemplate, TEMPLATE_BUCKET, TEMPLATE_MIME, templateKey, templateOutline, type TemplateKind } from "@/lib/templates/file";
import { outlineStructure } from "@/lib/templates/outline";
import { claimTemplateStep, fail, noStore, removeTemplateFile, templateAdminGuard } from "@/lib/templates/route-guard";

export const dynamic = "force-dynamic";
// "learn" is one Claude call with thinking (lib/formats/learn.ts), after one file read.
export const maxDuration = 120;

/** Live templates per org (0093's add_format_template has the same cap). */
const MAX_TEMPLATES = 20;

/**
 * Templates by upload (spec 2026-12-02 §3, 0093), admins only, any kind of org. Two steps, so the
 * file goes from the browser straight to the private bucket (a function body can't carry 5 MB):
 *
 * - `start` `{ name, size }`: the name must end in .docx, .pdf, .txt or .md, the size at most 5 MB;
 *   answers a fresh template id and a signed upload URL for `<org>/<template id>.<kind>` (made as
 *   the admin: storage's RLS checks the insert; the key is built from ids, never from the name).
 * - `learn` `{ templateId, kind }`: the file read back as the admin, its type sniffed from its
 *   bytes, parsed on the server (no macros, scripts or images; zip bombs refused), its STRUCTURE
 *   (never its text) sent to the learn step once, and the template saved (add_format_template
 *   checks the admin and that the file is there). A file that fails any step is deleted at once.
 *
 * The file name and text are never logged or stored; only counts are.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const guard = await templateAdminGuard(request, id);
  if ("response" in guard) return guard.response;
  const { db } = guard;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

  // "Ladda upp" orgs (0074) start every meeting in Enkel until the native document (PR D): no
  // upload (and no paid learn step) for a template nobody could start with.
  const org = await getOrg(db, id);
  if (!org || startsDocless(org)) return fail("docless", 409, t("api.templateDocless"));

  if (body?.action === "start") {
    const kind = claimedTemplateKind(body.name);
    if (!kind) return fail("bad_type", 415, t("api.templateBadType"));
    const size = body.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return fail("bad_request", 400, t("api.templateBadType"));
    if (size > MAX_TEMPLATE_BYTES) return fail("too_large", 413, t("api.templateTooLarge"));
    const limited = await claimTemplateStep(db, id, "start", t);
    if (limited) return limited;
    const templateId = randomUUID();
    const key = templateKey(id, templateId, kind)!;
    const { data, error } = await db.storage.from(TEMPLATE_BUCKET).createSignedUploadUrl(key);
    if (error || !data) {
      console.error(`templates: sign: ${error?.message ?? "no url"}`.slice(0, 200));
      return fail("error", 500, t("api.generic"));
    }
    return NextResponse.json({ templateId, kind, uploadUrl: data.signedUrl, contentType: TEMPLATE_MIME[kind] }, { headers: noStore });
  }

  if (body?.action !== "learn") return fail("bad_request", 400, t("api.generic"));
  const key = templateKey(id, body.templateId, body.kind);
  if (!key) return fail("bad_request", 400, t("api.templateGone"));
  const templateId = body.templateId as string;
  const kind = body.kind as TemplateKind;

  // A template already saved under this id keeps its file: a repeated "learn" changes nothing.
  const { data: existing, error: existingError } = await db.from("format_templates").select("id").eq("id", templateId).maybeSingle();
  if (existingError) {
    console.error(`templates: existing: ${existingError.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (existing) return fail("exists", 409, t("api.templateGone"));

  const limited = await claimTemplateStep(db, id, "parse", t);
  if (limited) return limited;
  const refuse = async (error: string, status: number, message: string) => {
    await removeTemplateFile(db, key);
    return fail(error, status, message);
  };

  const { data: file, error: downloadError } = await db.storage.from(TEMPLATE_BUCKET).download(key);
  if (downloadError || !file) return fail("upload_gone", 404, t("api.templateGone"));
  if (file.size > MAX_TEMPLATE_BYTES) return refuse("upload_size", 422, t("api.templateTooLarge"));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffTemplate(bytes, kind);
  if (!sniffed.ok) {
    const message = { type: t("api.templateBadType"), size: t("api.templateTooLarge"), empty: t("api.templateEmpty") }[sniffed.reason];
    return refuse(`upload_${sniffed.reason}`, 422, message);
  }

  let structure;
  try {
    const { data: people, error: peopleError } = await db.from("people").select("name").eq("org_id", id);
    if (peopleError) throw new Error(`people: ${peopleError.message}`);
    // A label holding one of the org's first names never leaves the file (lib/formats/structure.ts).
    const names = firstNames(((people ?? []) as { name: string }[]).map((p) => p.name));
    structure = outlineStructure(await templateOutline(bytes, kind), { names });
  } catch (err) {
    // The error's name only: a library's message may quote the file.
    console.error(`templates: read ${kind}: ${(err as Error).name}`);
    return refuse("upload_unreadable", 422, t("api.templateUnreadable"));
  }
  if (!structure.title && !structure.headings.length && !structure.topItems.length && !structure.tableLabels.length) {
    return refuse("upload_empty", 422, t("api.templateEmpty"));
  }
  // The cap (20 live templates, add_format_template checks it again) before the paid call.
  const { count, error: countError } = await db.from("format_templates").select("id", { count: "exact", head: true }).eq("org_id", id).is("deleted_at", null);
  if (countError) {
    console.error(`templates: count: ${countError.message}`.slice(0, 200));
    return refuse("error", 500, t("api.generic"));
  }
  if ((count ?? 0) >= MAX_TEMPLATES) return refuse("too_many", 409, t("api.templateTooMany"));
  console.info(`templates: learn ${kind}, ${structure.headings.length} headings, ${structure.topItems.length} items`);

  const res = await proposeFormat({ orgId: id, docs: [{ isTemplate: false, structure }], note: UPLOADED_TEMPLATE_NOTE });
  if (!res.ok) {
    if (res.error === "spend") return refuse("spend", 503, t("api.templateSpend"));
    return refuse(res.error, 502, t("api.templateFailed"));
  }

  const { data: profileId, error } = await db.rpc("add_format_template", {
    p_org_id: id,
    p_template_id: templateId,
    p_profile: res.profile,
    p_name: res.profile.title,
    p_file_kind: kind,
    p_file_size: bytes.length,
  });
  if (error) {
    if (error.code === "42501") return refuse("forbidden", 403, t("api.templateAdminsOnly"));
    if (error.code === "P0001") return refuse("too_many", 409, t("api.templateTooMany"));
    if (error.code === "P0002") return fail("upload_gone", 404, t("api.templateGone"));
    // The same id saved by a request that won the race: its file is that template's, kept.
    if (error.code === "23505") return fail("exists", 409, t("api.templateGone"));
    console.error(`templates: add: ${error.code ?? error.message}`.slice(0, 200));
    return refuse("error", 500, t("api.templateFailed"));
  }
  const { data: row } = await db.from("format_templates").select("name").eq("id", templateId).maybeSingle();
  return NextResponse.json(
    { template: { id: templateId, profileId: profileId as string, name: (row?.name as string | undefined) ?? res.profile.title }, explanation: res.explanation },
    { headers: noStore },
  );
}
