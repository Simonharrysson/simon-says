import { after, NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { maybeTick } from "@/lib/meetings/tick";
import { IngestError, ingestSegments } from "@/lib/segments/ingest";
import { driftReason } from "@/lib/segments/drift";
import { driftFixOn, queueDrift, repairDrift } from "@/lib/segments/drift-fix";
import { memberRole } from "@/lib/db/orgs";
import { canRunMeeting } from "@/lib/meetings/access";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// A notes tick (Claude + Docs) may run after the response, in after().
export const maxDuration = 300;
/** The tick must finish inside maxDuration (and so inside its 6-min lease, 0020). */
const TICK_BUDGET_MS = 270_000;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * Body: `{ segments: SegmentIn[], merges?: MergeIn[] }`. Any member of the förening. All
 * validation is in ingestSegments; resending a batch is safe (stored once).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const deadlineAt = new Date(Date.now() + TICK_BUDGET_MS);
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  if (!isUuid(id)) return fail("not_found", 404);

  const { data: meeting, error } = await supabase
    .from("meetings")
    .select("id, org_id")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`segments: meeting: ${error.message}`);
  if (!meeting) return fail("not_found", 404);
  if (!canRunMeeting(await memberRole(supabase, meeting.org_id, user.id))) return fail("not_member", 403);

  const body = (await request.json().catch(() => null)) as { segments?: unknown; merges?: unknown } | null;
  if (!body || typeof body !== "object") return fail("bad_request", 400);

  try {
    const result = await ingestSegments(meeting.id, body.segments, body.merges, { callerId: user.id });
    // Due notes tick after the response; maybeTick never throws.
    after(() => maybeTick(meeting.id, {}, { deadlineAt }));
    // Drift guard (0088): a line heard in a language nobody spoke is queued and, once its audio is
    // saved, re-heard in the meeting's language. Never in the way of the ingest.
    if (driftFixOn()) {
      const rows = driftCandidates(body.segments).filter((r) => driftReason(r.text, r.lang));
      if (rows.length) after(() => queueDrift(meeting.id, rows).then((n) => (n > 0 ? repairDrift(meeting.id) : undefined)));
    }
    return NextResponse.json(result, { headers: noStore });
  } catch (e) {
    if (e instanceof IngestError) return fail(e.code, e.status);
    throw e;
  }
}

/** The posted lines in the shape the drift check needs (already validated by ingestSegments). */
function driftCandidates(raw: unknown): { elSessionId: string; segmentIndex: number; runIndex: number; text: string; lang?: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const o = r as Record<string, unknown>;
    if (typeof o?.elSessionId !== "string" || typeof o.text !== "string" || typeof o.segmentIndex !== "number" || typeof o.runIndex !== "number") return [];
    return [{ elSessionId: o.elSessionId, segmentIndex: o.segmentIndex, runIndex: o.runIndex, text: o.text, ...(typeof o.lang === "string" ? { lang: o.lang } : {}) }];
  });
}
