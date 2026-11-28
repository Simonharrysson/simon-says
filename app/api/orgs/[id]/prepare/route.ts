import { refuseForetag } from "@/lib/foretag/guard";
import { refuseDocless } from "@/lib/orgs/doc-mode-guard";
import { NextResponse, type NextRequest } from "next/server";
import { apiT, localizeMessage, requestLocale } from "@/lib/i18n/api";
import { isUuid } from "@/lib/db/ids";
import { isMeetingType, PrepareBodySchema } from "@/lib/prepare/draft";
import { loadDraft, savePrepared } from "@/lib/prepare/prepare";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// Creating the Doc, sharing it with the members and two more Google batches.
export const maxDuration = 120;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

async function signedIn() {
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  return { db, user };
}

/**
 * Förbered möte, the draft: `?typ=veckomote|arsmote&datum=YYYY-MM-DD` (an agenda prepared as a
 * Styrelsemöte before todo #15 still comes back as one). The format's
 * standing items, "Från förra veckan" with the previous meeting's open tasks, recurring topics as
 * unticked suggestions; an agenda already prepared for that date comes back to be edited. Members only.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  // Förening only: never for a Företag (0050, lib/foretag/guard.ts).
  const foretagRefusal = await refuseForetag(id);
  if (foretagRefusal) return foretagRefusal;
  // "Ladda upp" (0072): the förening keeps no Google Docs; an agenda Doc is never written for it.
  const doclessRefusal = await refuseDocless(id, t("api.needsDrive"));
  if (doclessRefusal) return doclessRefusal;
  const { db, user } = await signedIn();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  const type = request.nextUrl.searchParams.get("typ") ?? "veckomote";
  const date = request.nextUrl.searchParams.get("datum") ?? "";
  if (!isMeetingType(type)) return fail("bad_request", 400, t("api.invalidMeetingType"));
  try {
    const res = await loadDraft(db, id, type, date);
    if (!res.ok) return fail(res.error, res.status, localizeMessage(res.message, requestLocale(request)));
    return NextResponse.json(res.draft, { headers: noStore });
  } catch (err) {
    console.error(`prepare: draft: ${(err as Error).message}`);
    return fail("draft_failed", 500, t("api.draftFailed"));
  }
}

/**
 * "Skapa dagordning": body `{ type, date, time?, items: [{ id, label, source, on, tasks? }] }`.
 * Creates the agenda Doc in the förening's meeting folder (shared with the members) or, preparing
 * again for the same date, edits it (only Simon Says' own lines; human edits win). Returns
 * `{ docUrl, docName, date, created, reordered }`.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  // Förening only: never for a Företag (0050, lib/foretag/guard.ts).
  const foretagRefusal = await refuseForetag(id);
  if (foretagRefusal) return foretagRefusal;
  // "Ladda upp" (0072): the förening keeps no Google Docs; an agenda Doc is never written for it.
  const doclessRefusal = await refuseDocless(id, t("api.needsDrive"));
  if (doclessRefusal) return doclessRefusal;
  const { db, user } = await signedIn();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  const parsed = PrepareBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("bad_request", 400, t("api.invalidAgenda"));
  try {
    const res = await savePrepared(db, user, id, parsed.data);
    if (!res.ok) return fail(res.error, res.status, localizeMessage(res.message, requestLocale(request)));
    const { ok: _ok, ...body } = res;
    return NextResponse.json(body, { headers: noStore });
  } catch (err) {
    console.error(`prepare: save: ${(err as Error).message}`);
    return fail("save_failed", 500, t("api.agendaSaveFailed"));
  }
}
