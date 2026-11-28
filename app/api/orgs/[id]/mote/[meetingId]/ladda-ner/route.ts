import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { meetingDocx } from "@/lib/export/docx";
import { contentDisposition, exportFilename, exportModel, isExportFormat } from "@/lib/export/model";
import { meetingPdf } from "@/lib/export/pdf";
import { loadOrgMeeting } from "@/lib/home/meeting";
import { apiT } from "@/lib/i18n/api";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message?: string) => NextResponse.json({ error, ...(message ? { message } : {}) }, { status, headers: noStore });

/**
 * "Ladda ner" (0072): the meeting as Word (`?format=docx`) or PDF (`?format=pdf`), for any
 * förening or Företag meeting, with or without a Google Doc. Exactly what the meeting page shows
 * this viewer: `loadOrgMeeting` reads as the user (RLS: members who may see the meeting, a
 * guest's own grant), so a meeting they may not see is a 404 here too. Decisions and tasks only,
 * with the moments the viewer may follow; never the transcript. Not cached, not logged (counts only).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string; meetingId: string }> }) {
  const t = apiT(request);
  const { id, meetingId } = await params;
  const format = request.nextUrl.searchParams.get("format");
  if (!isUuid(id) || !isUuid(meetingId)) return fail("not_found", 404);
  if (!isExportFormat(format)) return fail("bad_request", 400);
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  const page = await loadOrgMeeting(db, user.id, id, meetingId);
  if (!page) return fail("not_found", 404);
  const model = exportModel(page);
  let body: Buffer;
  try {
    body = format === "docx" ? await meetingDocx(model) : await meetingPdf(model);
  } catch (err) {
    console.error(`export: ${format}: ${(err as Error).message}`.slice(0, 200));
    return fail("export_failed", 500, t("api.exportFailed"));
  }
  console.info(`export: ${format}, ${model.decisions.length} decisions, ${model.tasks.length} tasks`);
  return new NextResponse(new Uint8Array(body), {
    headers: {
      ...noStore,
      "content-type": format === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf",
      "content-disposition": contentDisposition(exportFilename(model, format)),
      "content-length": String(body.length),
      "x-content-type-options": "nosniff",
    },
  });
}
