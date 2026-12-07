import { after, NextResponse, type NextRequest } from "next/server";
import { audioPath, AUDIO_BUCKET, checkChunkBody, mayUpload, parseChunkHeaders } from "@/lib/audio/upload";
import { isUuid } from "@/lib/db/ids";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { driftFixOn, hasPendingDrift, repairDrift } from "@/lib/segments/drift-fix";
import { enqueueVoiceJob, scoreReadyChunks } from "@/lib/voice/jobs";
import { voiceIdOn } from "@/lib/voice/on";

export const dynamic = "force-dynamic";
// Röster: after the response (after()), the meeting's earlier chunks whose lines are in are scored
// here, in this function (lib/voice/jobs.ts): up to ~40 s of work.
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * One chunk of the meeting's audio (lib/audio/recorder.ts), a standalone WebM/Opus file of about
 * 30 s, saved 90 days for the Simon Says team (0079). Only the person who started the meeting,
 * only while it runs (plus a short grace for the last chunk), never a Testmöte. The server picks
 * the path and the seq (idempotent on the chunk id) and puts the file with the service role: the
 * bucket has no policies, so no signed-in user can read, list or write it directly.
 *
 * Headers: content-type audio/webm, x-audio-chunk-id (uuid), x-audio-started-at (ISO),
 * x-audio-duration-ms. Body: the file.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  if (!isUuid(id)) return fail("not_found", 404);

  const meta = parseChunkHeaders(request.headers);
  if ("error" in meta) return fail(meta.error, meta.status);

  // Read as the user first: a meeting they can't see is a 404, exactly as everywhere else.
  const { data: visible, error: visError } = await supabase.from("meetings").select("id").eq("id", id).maybeSingle();
  if (visError) throw new Error(`audio: meeting: ${visError.message}`);
  if (!visible) return fail("not_found", 404);
  const admin = supabaseAdmin();
  const { data: meeting, error } = await admin.from("meetings").select("id, org_id, started_by, status, ended_at, is_test").eq("id", id).maybeSingle();
  if (error) throw new Error(`audio: meeting: ${error.message}`);
  if (!meeting) return fail("not_found", 404);
  const refused = mayUpload(meeting, user.id);
  if (refused) return fail(refused.error, refused.status);

  const bytes = new Uint8Array(await request.arrayBuffer());
  const bad = checkChunkBody(bytes);
  if (bad) return fail(bad.error, bad.status);

  const { data: reserved, error: reserveError } = await admin.rpc("reserve_audio_chunk", {
    p_meeting_id: meeting.id,
    p_user_id: user.id,
    p_chunk_id: meta.chunkId,
    p_started_at: meta.startedAt.toISOString(),
    p_duration_ms: meta.durationMs,
    p_bytes: bytes.byteLength,
  });
  // 23514: the seq cap (5000 chunks a meeting) or a bad value; never worth a retry.
  if (reserveError?.code === "23514") return fail("too_many", 409);
  if (reserveError) throw new Error(`audio: reserve: ${reserveError.message}`);
  const row = (Array.isArray(reserved) ? reserved[0] : reserved) as { seq: number | null; org_id: string; uploaded: boolean; refusal: string | null } | undefined;
  if (!row) throw new Error("audio: reserve returned nothing");
  // 6 new chunks a minute per user (the browser waits and retries); a meeting's audio caps out at
  // 4 h 15 min and 70 MB, and never adds up to more than the time since the meeting started.
  if (row.refusal === "rate") return fail("rate", 429);
  if (row.refusal) return fail(row.refusal, 409);
  if (row.seq === null) throw new Error("audio: reserve gave no seq");
  // A retry of a chunk already saved: answered at once, but still queued for Röster (the first
  // try may have saved the file and then failed before queueing it).
  if (row.uploaded) {
    await queueVoice(meeting.id, row.seq);
    return NextResponse.json({ ok: true, seq: row.seq }, { headers: noStore });
  }

  const path = audioPath(row.org_id, meeting.id, row.seq);
  // upsert: a retry of the same chunk id has the same seq, so it may overwrite its own half-done file.
  const { error: putError } = await admin.storage.from(AUDIO_BUCKET).upload(path, bytes, { contentType: "audio/webm", upsert: true, cacheControl: "0" });
  if (putError) {
    console.error(`audio ${meeting.id}/${row.seq}: upload failed: ${putError.message}`.slice(0, 300));
    return fail("storage", 503);
  }
  const { error: markError } = await admin
    .from("meeting_audio_chunks")
    .update({ uploaded_at: new Date().toISOString() })
    .eq("meeting_id", meeting.id)
    .eq("seq", row.seq);
  if (markError) console.error(`audio ${meeting.id}/${row.seq}: mark: ${markError.message}`.slice(0, 300));
  // Röster (0081, 0106): who is speaking, when anyone in the förening has enrolled their voice. This
  // chunk is queued; the earlier ones whose lines are in by now are scored after the response. Never
  // in the way of the upload: a failure here is logged and the cron (/api/cron/voice) tries again.
  if (!markError) await queueVoice(meeting.id, row.seq);
  // Drift guard (0088): lines waiting for this audio are re-heard now (a cheap check first).
  if (!markError && driftFixOn() && (await hasPendingDrift(meeting.id))) after(() => repairDrift(meeting.id));
  return NextResponse.json({ ok: true, seq: row.seq }, { headers: noStore });
}

/** Queue a saved chunk for Röster and score this meeting's ready chunks after the response. */
async function queueVoice(meetingId: string, seq: number) {
  if (!voiceIdOn()) return;
  const queued = await enqueueVoiceJob(meetingId, seq).catch((e: Error) => {
    console.error(`audio ${meetingId}/${seq}: voice queue: ${e.message}`.slice(0, 300));
    return false;
  });
  if (queued) after(() => scoreReadyChunks(meetingId).catch((e: Error) => console.error(`audio ${meetingId}/${seq}: voice: ${e.message}`.slice(0, 300))));
}
