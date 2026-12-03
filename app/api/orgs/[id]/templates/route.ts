import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getOrg } from "@/lib/db/orgs";
import { forceLearned, proposeFormat } from "@/lib/formats/learn";
import { UPLOADED_TEMPLATE_NOTE } from "@/lib/formats/learn-prompt";
import { firstNames } from "@/lib/formats/structure";
import { apiT } from "@/lib/i18n/api";
import { previewBlocks } from "@/lib/meetings/start-preview";
import { stockholmDay } from "@/lib/notes/tasks";
import { startsDocless } from "@/lib/orgs/doc-mode";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { claimedTemplateKind, MAX_TEMPLATE_BYTES, sniffTemplate, TEMPLATE_BUCKET, TEMPLATE_MIME, templateKey, templateOutline, type TemplateKind } from "@/lib/templates/file";
import { outlineFixedText, outlineStructure } from "@/lib/templates/outline";
import { claimTemplateStep, fail, noStore, removeTemplateFile, templateAdminGuard } from "@/lib/templates/route-guard";

export const dynamic = "force-dynamic";
// "learn" is one Claude call with thinking (lib/formats/learn.ts), after one file read.
export const maxDuration = 120;

/** Live templates per org (0093's add_format_template and ensure_format_template have the same cap). */
const MAX_TEMPLATES = 20;

/**
 * Templates by upload (spec 2026-12-02 §3, 0093), admins only, any org that keeps its documents
 * in Drive. The file goes from the browser straight to the private bucket (a function body can't
 * carry 5 MB); only the server writes or deletes there (service role, after this admin check).
 *
 * - `start` `{ name, size }`: a .docx, .pdf, .txt or .md of at most 5 MB → a fresh template id and
 *   a signed upload URL for `<org>/<template id>.<kind>` (the key is built from ids, never the name).
 * - `learn` `{ templateId, kind }`: the file read back by the server, its type sniffed from its bytes,
 *   parsed in a killable sandbox, its STRUCTURE (standing labels and counts, never its text) sent
 *   to the learn step once, its fixed wording found here (never sent). Answers the proposal and its
 *   page; NOTHING is saved and no member sees anything until the admin saves it.
 * - `save` `{ templateId, kind, profile }`: the proposal, validated again, saved as the template
 *   (add_format_template checks the admin, the file and the cap).
 * - `discard` `{ templateId, kind }`: the admin said no: the file is removed.
 * A file that fails any step is removed at once; one never saved is swept by the cron after 2 h.
 * The file name and text are never logged or stored; only counts are.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  // Ids are lowercase everywhere (storage keys, 0093's name check): an uppercase URL is the same org.
  const id = (await params).id.toLowerCase();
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
    const key = templateKey(id, templateId, kind);
    if (!key) return fail("bad_request", 400, t("api.generic"));
    // Signed by the server for this one fresh key (members and admins can't write to the bucket).
    // Supabase Storage fixes an upload URL's lifetime at 2 h; the file isn't a template until saved.
    const { data, error } = await supabaseAdmin().storage.from(TEMPLATE_BUCKET).createSignedUploadUrl(key);
    if (error || !data) {
      console.error(`templates: sign: ${error?.message ?? "no url"}`.slice(0, 200));
      return fail("error", 500, t("api.generic"));
    }
    return NextResponse.json({ templateId, kind, uploadUrl: data.signedUrl, contentType: TEMPLATE_MIME[kind] }, { headers: noStore });
  }

  const action = body?.action;
  if (action !== "learn" && action !== "save" && action !== "discard") return fail("bad_request", 400, t("api.generic"));
  const key = templateKey(id, body?.templateId, body?.kind);
  if (!key) return fail("bad_request", 400, t("api.templateGone"));
  const templateId = body!.templateId as string;
  const kind = body!.kind as TemplateKind;

  // A template already saved under this id keeps its file: nothing here may touch it.
  const { data: existing, error: existingError } = await supabaseAdmin().from("format_templates").select("id").eq("id", templateId).maybeSingle();
  if (existingError) {
    console.error(`templates: existing: ${existingError.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (existing) return fail("exists", 409, t("api.templateGone"));
  const refuse = async (error: string, status: number, message: string) => {
    await removeTemplateFile(key);
    return fail(error, status, message);
  };

  if (action === "discard") {
    await removeTemplateFile(key);
    return NextResponse.json({ ok: true }, { headers: noStore });
  }

  if (action === "save") {
    // The proposal comes back from the browser: forced and validated again (schema keys only).
    const raw = body!.profile;
    const profile = raw && typeof raw === "object" ? forceLearned({ ...(raw as Record<string, unknown>), requiredItems: [] }) : null;
    if (!profile) return fail("invalid_profile", 400, t("api.invalidFormat"));
    const { data: profileId, error } = await db.rpc("add_format_template", {
      p_org_id: id,
      p_template_id: templateId,
      p_profile: profile,
      p_name: profile.title,
      p_file_kind: kind,
      p_file_size: typeof body!.size === "number" && Number.isInteger(body!.size) && (body!.size as number) > 0 ? Math.min(body!.size as number, MAX_TEMPLATE_BYTES) : null,
    });
    if (error) {
      if (error.code === "42501") return fail("forbidden", 403, t("api.templateAdminsOnly"));
      if (error.code === "P0001") return refuse("too_many", 409, t("api.templateTooMany"));
      if (error.code === "P0002") return fail("upload_gone", 404, t("api.templateGone"));
      // The same id saved by a request that won the race: its file is that template's, kept.
      if (error.code === "23505") return fail("exists", 409, t("api.templateGone"));
      console.error(`templates: add: ${error.code ?? error.message}`.slice(0, 200));
      return fail("error", 500, t("api.templateFailed"));
    }
    const { data: row } = await db.from("format_templates").select("name").eq("id", templateId).maybeSingle();
    return NextResponse.json({ template: { id: templateId, profileId: profileId as string, name: (row?.name as string | undefined) ?? profile.title } }, { headers: noStore });
  }

  // learn
  const limited = await claimTemplateStep(db, id, "parse", t);
  if (limited) return limited;
  const { data: file, error: downloadError } = await supabaseAdmin().storage.from(TEMPLATE_BUCKET).download(key);
  if (downloadError || !file) return fail("upload_gone", 404, t("api.templateGone"));
  if (file.size > MAX_TEMPLATE_BYTES) return refuse("upload_size", 422, t("api.templateTooLarge"));
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffTemplate(bytes, kind);
  if (!sniffed.ok) {
    const message = { type: t("api.templateBadType"), size: t("api.templateTooLarge"), empty: t("api.templateEmpty") }[sniffed.reason];
    return refuse(`upload_${sniffed.reason}`, 422, message);
  }

  let structure;
  let fixed;
  try {
    const { data: people, error: peopleError } = await db.from("people").select("name").eq("org_id", id);
    if (peopleError) throw new Error(`people: ${peopleError.message}`);
    // A label or line holding one of the org's first names never leaves the file (lib/formats/structure.ts).
    const names = firstNames(((people ?? []) as { name: string }[]).map((p) => p.name));
    const outline = await templateOutline(bytes, kind);
    structure = outlineStructure(outline, { names });
    fixed = outlineFixedText(outline, { names });
  } catch (err) {
    // The error's name only: a library's message may quote the file.
    console.error(`templates: read ${kind}: ${(err as Error).name}`);
    return refuse("upload_unreadable", 422, t("api.templateUnreadable"));
  }
  if (!structure.title && !structure.headings.length && !structure.topItems.length && !structure.tableLabels.length) {
    return refuse("upload_empty", 422, t("api.templateEmpty"));
  }

  // Before the paid call: the cap, then the learn step's own hourly claim (atomic, 0093). The
  // template's name can't collide: it is made free when saved (" 2", " 3"…).
  const { count, error: countError } = await db.from("format_templates").select("id", { count: "exact", head: true }).eq("org_id", id).is("deleted_at", null);
  if (countError) {
    console.error(`templates: count: ${countError.message}`.slice(0, 200));
    return refuse("error", 500, t("api.generic"));
  }
  if ((count ?? 0) >= MAX_TEMPLATES) return refuse("too_many", 409, t("api.templateTooMany"));
  const { data: claimed, error: claimError } = await db.rpc("claim_template_learn", { p_org_id: id });
  if (claimError) {
    console.error(`templates: learn claim: ${claimError.code ?? claimError.message}`.slice(0, 200));
    return refuse("error", 500, t("api.generic"));
  }
  if (claimed !== true) return refuse("rate_limited", 429, t("api.uploadRateLimited"));
  console.info(`templates: learn ${kind}, ${structure.headings.length} headings, ${structure.topItems.length} items, ${fixed.intro.length + fixed.outro.length} fixed lines`);

  const res = await proposeFormat({ orgId: id, docs: [{ isTemplate: false, structure }], note: UPLOADED_TEMPLATE_NOTE });
  if (!res.ok) {
    if (res.error === "spend") return refuse("spend", 503, t("api.templateSpend"));
    return refuse(res.error, 502, t("api.templateFailed"));
  }
  // The org's own wording, kept as written: found here, never sent to Claude.
  const profile = forceLearned({
    ...res.profile,
    requiredItems: [],
    ...(fixed.intro.length ? { intro: fixed.intro } : {}),
    ...(fixed.outro.length ? { outro: fixed.outro } : {}),
    ...(fixed.signatures.length ? { signatures: fixed.signatures } : {}),
  });
  if (!profile) return refuse("malformed", 502, t("api.templateFailed"));
  return NextResponse.json(
    { proposal: { profile, name: profile.title, size: bytes.length, blocks: previewBlocks({ profile, date: stockholmDay(new Date()) }) } },
    { headers: noStore },
  );
}
