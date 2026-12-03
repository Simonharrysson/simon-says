import { createHash, randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { importProtocolPart } from "@/lib/history/import-one";
import { MAX_DOC_CHARS } from "@/lib/history/extract-prompt";
import { SandboxBusyError } from "@/lib/history/parse-sandbox";
import { importAudience } from "@/lib/history/store";
import {
  claimedKind,
  extractUploadText,
  kindOfPath,
  MAX_UPLOAD_BYTES,
  PROTOCOL_UPLOADS,
  sniff,
  splitUpload,
  UPLOAD_MIME,
  uploadPathOk,
  uploadTitle,
} from "@/lib/history/upload-file";
import { apiT, requestLocale } from "@/lib/i18n/api";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// "import" is one Claude call (one meeting), as POST /history/import; the extraction times out at 110 s.
export const maxDuration = 180;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * "Läs in gamla protokoll" from files (0074), admins only, any kind of org. The browser does,
 * per file, one step at a time (so the admin sees progress and every request stays small):
 *
 * - `start` `{ name, size }`: the name must end in .pdf, .docx or .txt and the size be at most
 *   10 MB; answers a signed upload URL for a fresh object `<org>/<uuid>.<ext>` in the private
 *   bucket (made as the admin: storage's RLS checks the insert). The bytes go from the browser
 *   straight to storage (a function body could not carry 10 MB).
 * - `read` `{ path, name, modified? }`: the object read back as the admin, its type sniffed from
 *   its bytes, its text extracted and split into meetings exactly as a Drive Doc is →
 *   `{ meetings: [{ date, dateInferred }] }`. A file that is not what it claims, empty, or not one
 *   readable set of protocols is deleted at once.
 * - `import` `{ path, name, modified?, section, sections, audience? }`: that meeting's text to Claude (the
 *   same extraction, the same 60 per 24 h, the same save as a Drive import, under
 *   `upload_<sha-256 of the file>`: the same file imported again replaces itself). The file is
 *   deleted after its last meeting. `audience` (0082): who reads it; missing: the org's default.
 * - DELETE `{ path }`: the admin's own upload removed (done, or given up). The cron removes any
 *   left behind after two hours.
 *
 * The text goes to Claude only (the admin was told); the file name, the text and the items are
 * never logged.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const guard = await adminGuard(request, id);
  if ("response" in guard) return guard.response;
  const { db } = guard;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;

  if (action === "start") {
    const name = typeof body?.name === "string" ? body.name : "";
    const kind = claimedKind(name);
    if (!kind) return fail("bad_type", 415, t("api.uploadBadType"));
    const size = body?.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return fail("bad_request", 400, t("api.uploadBadType"));
    if (size > MAX_UPLOAD_BYTES) return fail("too_large", 413, t("api.uploadTooLarge"));
    const limited = await claim(db, id, "start", t);
    if (limited) return limited;
    const path = `${id}/${randomUUID()}.${kind}`;
    const { data, error } = await db.storage.from(PROTOCOL_UPLOADS).createSignedUploadUrl(path);
    if (error || !data) {
      console.error(`history/upload: sign: ${error?.message ?? "no url"}`.slice(0, 200));
      return fail("error", 500, t("api.generic"));
    }
    return NextResponse.json({ path, uploadUrl: data.signedUrl, contentType: UPLOAD_MIME[kind] }, { headers: noStore });
  }

  if (action !== "read" && action !== "import") return fail("bad_request", 400, t("api.generic"));
  const path = body?.path;
  if (!uploadPathOk(path, id)) return fail("bad_request", 400, t("api.uploadGone"));
  const name = typeof body?.name === "string" ? body.name : "";
  const modified = typeof body?.modified === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.modified) ? body.modified : undefined;

  // Every read-back parses a file (the read step, and each meeting's import): at most 200 an hour.
  const limited = await claim(db, id, "parse", t);
  if (limited) return limited;
  const read = await readUpload(db, path, name, modified);
  // The instance's parse slot is taken (lib/history/parse-sandbox.ts): the file stays, try again.
  if (!read.ok && read.reason === "busy") return fail("busy", 503, t("api.parseBusy"));
  if (!read.ok) {
    await remove(db, path);
    const message = { gone: t("api.uploadGone"), type: t("api.uploadBadType"), size: t("api.uploadTooLarge"), empty: t("api.uploadEmpty"), unreadable: t("api.uploadUnreadable"), many: t("api.manyMeetings"), busy: t("api.parseBusy") }[read.reason];
    return fail(`upload_${read.reason}`, read.reason === "gone" ? 404 : 422, message);
  }

  if (action === "read") {
    console.info(`history/upload: read ${read.kind}, ${read.sections.length} meetings`);
    return NextResponse.json({ meetings: read.sections.map((s) => ({ date: s.date, dateInferred: s.dateInferred, long: s.text.length > MAX_DOC_CHARS })) }, { headers: noStore });
  }

  const section = body?.section;
  const sections = body?.sections;
  if (!Number.isInteger(section) || !Number.isInteger(sections) || (section as number) < 0 || (section as number) >= (sections as number) || (sections as number) > 60) {
    return fail("bad_request", 400, t("api.generic"));
  }
  if (read.sections.length !== sections) {
    await remove(db, path);
    return fail("upload_changed", 409, t("api.uploadChanged"));
  }
  let picked;
  try {
    picked = await importAudience(db, id, body?.audience);
  } catch (err) {
    console.error(`history/upload: ${(err as Error).message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  if (!picked.ok) return fail("bad_request", 400, t("api.generic"));
  const { data: people, error: peopleError } = await db.from("people").select("name").eq("org_id", id);
  if (peopleError) {
    console.error(`history/upload: people: ${peopleError.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  const res = await importProtocolPart(
    db,
    {
      orgId: id,
      fileId: read.fileId,
      section: section as number,
      sections: sections as number,
      part: read.sections[section as number],
      people: ((people ?? []) as { name: string }[]).map((p) => p.name),
      audience: picked.audience,
    },
    async () => modified ?? null,
    { locale: requestLocale(request) },
  );
  // The last meeting of the file: its text is in the history now, the file is not needed.
  if (res.ok && section === (sections as number) - 1) await remove(db, path);
  if (!res.ok) return fail(res.error, res.status, res.message);
  const { ok: _ok, ...out } = res;
  return NextResponse.json(out, { headers: noStore });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const guard = await adminGuard(request, id);
  if ("response" in guard) return guard.response;
  const body = (await request.json().catch(() => null)) as { path?: unknown } | null;
  if (!uploadPathOk(body?.path, id)) return fail("bad_request", 400, t("api.uploadGone"));
  await remove(guard.db, body!.path as string);
  return NextResponse.json({ ok: true }, { headers: noStore });
}

async function adminGuard(request: NextRequest, id: string): Promise<{ db: SupabaseClient } | { response: NextResponse }> {
  const t = apiT(request);
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { response: fail("unauthenticated", 401, t("api.unauthenticated")) };
  if (!isUuid(id)) return { response: fail("not_found", 404, t("api.orgNotFound")) };
  const role = await myRole(db, id);
  if (!role) return { response: fail("not_found", 404, t("api.orgNotFound")) };
  if (role !== "admin") return { response: fail("forbidden", 403, t("api.uploadAdminsOnly")) };
  return { db };
}

type ReadResult =
  | { ok: true; kind: ReturnType<typeof kindOfPath>; fileId: string; sections: Extract<ReturnType<typeof splitUpload>, { ok: true }>["sections"] }
  | { ok: false; reason: "gone" | "type" | "size" | "empty" | "unreadable" | "many" | "busy" };

/** The upload read back as the admin (RLS), checked, its text split into meetings. */
async function readUpload(db: SupabaseClient, path: string, name: string, modified: string | undefined): Promise<ReadResult> {
  const { data, error } = await db.storage.from(PROTOCOL_UPLOADS).download(path);
  if (error || !data) return { ok: false, reason: "gone" };
  if (data.size > MAX_UPLOAD_BYTES) return { ok: false, reason: "size" };
  const bytes = new Uint8Array(await data.arrayBuffer());
  const kind = kindOfPath(path);
  const sniffed = sniff(bytes, kind);
  if (!sniffed.ok) return { ok: false, reason: sniffed.reason };
  let text: string;
  try {
    text = await extractUploadText(bytes, kind);
  } catch (err) {
    if (err instanceof SandboxBusyError) return { ok: false, reason: "busy" };
    console.error(`history/upload: extract ${kind}: ${(err as Error).name}`);
    return { ok: false, reason: "unreadable" };
  }
  if (!text.trim()) return { ok: false, reason: "empty" };
  const split = splitUpload(uploadTitle(name), text, modified);
  if (!split.ok) return { ok: false, reason: split.reason === "empty" ? "empty" : "many" };
  return { ok: true, kind, fileId: `upload_${createHash("sha256").update(bytes).digest("hex").slice(0, 40)}`, sections: split.sections };
}

/** The org's hourly upload limit (0074): null to go on, else the refusal. */
async function claim(db: SupabaseClient, orgId: string, kind: "start" | "parse", t: ReturnType<typeof apiT>): Promise<NextResponse | null> {
  const { data, error } = await db.rpc("claim_protocol_upload", { p_org_id: orgId, p_kind: kind });
  if (error) {
    if (error.code === "42501") return fail("forbidden", 403, t("api.uploadAdminsOnly"));
    console.error(`history/upload: claim: ${error.code ?? error.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  return data === true ? null : fail("rate_limited", 429, t("api.uploadRateLimited"));
}

async function remove(db: SupabaseClient, path: string): Promise<void> {
  const { error } = await db.storage.from(PROTOCOL_UPLOADS).remove([path]);
  if (error) console.error(`history/upload: remove: ${error.message}`.slice(0, 200));
}
