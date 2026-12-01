import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { checkWebhookToken, collectVoiceJob } from "@/lib/voice/jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };
const answer = (body: object, status: number) => NextResponse.json(body, { status, headers: noStore });

/**
 * pyannote calls this when an /identify job is done (Röster, 0081). Nothing in the call is trusted:
 * the URL carries our own per-job token (HMAC of the meeting and chunk), the job id must be the one
 * we stored for that chunk, and the result is fetched again from pyannote with our key
 * (collectVoiceJob). Anything else is a 404. Applying a result twice is impossible
 * (apply_voice_result), so a webhook racing the cron is harmless.
 */
export async function POST(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const meetingId = q.get("m") ?? "";
  const seq = Number(q.get("s"));
  if (!isUuid(meetingId) || !Number.isInteger(seq) || seq < 0 || seq >= 5000) return answer({ error: "not_found" }, 404);
  if (!checkWebhookToken(meetingId, seq, q.get("k"))) return answer({ error: "not_found" }, 404);
  const body = (await request.json().catch(() => null)) as { jobId?: unknown } | null;
  const jobId = typeof body?.jobId === "string" ? body.jobId : null;
  if (!jobId || jobId.length > 200) return answer({ error: "bad_request" }, 400);
  try {
    const result = await collectVoiceJob(meetingId, seq, jobId);
    if (result === "unknown") return answer({ error: "not_found" }, 404);
    return answer({ ok: true, result }, 200);
  } catch (e) {
    console.error(`pyannote webhook ${meetingId}/${seq}: ${(e as Error).message}`.slice(0, 300));
    // pyannote may retry; the cron collects it anyway.
    return answer({ error: "retry" }, 503);
  }
}
