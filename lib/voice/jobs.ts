import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { AUDIO_BUCKET, audioPath } from "@/lib/audio/upload";
import { decrypt } from "@/lib/crypto";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { chooseShift, lineTime, placeTurns, priorShift, SEARCH_MS, turnsFromOutput, WALL_SEARCH_MS, type IdentifyOutput, type LineTime } from "./align";
import { getJob, PyannoteError, startIdentify } from "./pyannote";
import { chunkSeconds, identifyUsd, reserveVoiceSpend, voiceAccessLost, voiceBlockedToday } from "./spend";

// Röster's pipeline (0081). The audio upload route queues one job per saved chunk when the
// meeting has anyone enrolled to match against, and submits it right after its response
// (after()). pyannote calls our webhook when the job is done; the webhook never trusts what it is
// sent, it fetches the job again with our key. The 5-minute cron drains whatever is left (a lost
// webhook, a failed submit). A job's result is applied once (apply_voice_result: only while the
// job is 'submitted' under that id), and only for people who still have a voice profile.

/** A job lease: no second submit or collect of the same job within this. */
const LEASE_MS = 90_000;
/** Submit attempts before a job is given up. */
const MAX_ATTEMPTS = 3;
/** The signed URL pyannote reads the chunk from. */
const SIGNED_URL_SECONDS = 15 * 60;
/** pyannote deletes outputs after 24 h: a job not collected by then is lost. */
const COLLECT_FOR_MS = 20 * 3600_000;
/** Lines this far around a chunk are compared with it. */
const LINE_MARGIN_MS = 40_000;
const DRAIN_SUBMIT = 20;
const DRAIN_COLLECT = 50;

const db = () => supabaseAdmin();

/** Matching is on: the switch, the key, a price (fail-safe: no price, no calls) and no kill switch. */
export function voiceIdOn(): boolean {
  const env = getEnv();
  return env.VOICE_ID_ENABLED && Boolean(env.PYANNOTE_API_KEY) && env.PYANNOTE_USD_PER_HOUR !== undefined && !env.KILL_SWITCH;
}

/** pyannote refusing our account (402 payment, 403 forbidden): no retry, one alert a day. */
const refused = (e: unknown) => e instanceof PyannoteError && (e.status === 402 || e.status === 403);

/** The webhook's per-job token (HMAC of the meeting and seq with CRON_SECRET). */
export function webhookToken(meetingId: string, seq: number): string {
  return createHmac("sha256", getEnv().CRON_SECRET).update(`pyannote:${meetingId}:${seq}`).digest("base64url");
}

export function checkWebhookToken(meetingId: string, seq: number, token: string | null): boolean {
  if (!token) return false;
  const want = Buffer.from(webhookToken(meetingId, seq));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got);
}

function webhookUrl(meetingId: string, seq: number): string | undefined {
  const app = getEnv().APP_URL.replace(/\/+$/, "");
  // pyannote can only call a public https address (not a laptop): the cron collects instead.
  if (!app.startsWith("https://")) return undefined;
  const q = new URLSearchParams({ m: meetingId, s: String(seq), k: webhookToken(meetingId, seq) });
  return `${app}/api/webhooks/pyannote?${q}`;
}

/**
 * Queue a job for a saved chunk, only when someone in the meeting's org has enrolled (no one to
 * match: no job, no cost). True when a job is queued (now or before).
 */
export async function enqueueVoiceJob(meetingId: string, seq: number): Promise<boolean> {
  if (!voiceIdOn()) return false;
  const { data: n, error } = await db().rpc("voice_candidate_count", { p_meeting_id: meetingId });
  if (error) throw new Error(`voice: candidates: ${error.message}`);
  if (!n) return false;
  const { error: ie } = await db().from("audio_voice_jobs").upsert({ meeting_id: meetingId, seq }, { onConflict: "meeting_id,seq", ignoreDuplicates: true });
  if (ie) throw new Error(`voice: queue: ${ie.message}`);
  return true;
}

interface JobRow {
  meeting_id: string;
  seq: number;
  job_id: string | null;
  status: string;
  attempts: number;
  created_at: string;
}

const free = () => `leased_until.is.null,leased_until.lt.${new Date().toISOString()}`;

/**
 * Take a job's lease while it has `status`. Null: someone else has it, or it moved on. A
 * compare-and-set on the lease it had (counted, not returned: PostgREST would filter the returned
 * row by the old lease and hide a successful update).
 */
async function lease(meetingId: string, seq: number, status: "queued" | "submitted", bump = false): Promise<JobRow | null> {
  const { data: cur, error: ce } = await db()
    .from("audio_voice_jobs")
    .select("meeting_id, seq, job_id, status, attempts, created_at, leased_until")
    .eq("meeting_id", meetingId)
    .eq("seq", seq)
    .maybeSingle();
  if (ce) throw new Error(`voice: lease: ${ce.message}`);
  const row = cur as (JobRow & { leased_until: string | null }) | null;
  if (!row || row.status !== status) return null;
  if (row.leased_until && Date.parse(row.leased_until) > Date.now()) return null;
  const attempts = bump ? row.attempts + 1 : row.attempts;
  const q = db()
    .from("audio_voice_jobs")
    .update({ leased_until: new Date(Date.now() + LEASE_MS).toISOString(), updated_at: new Date().toISOString(), attempts }, { count: "exact" })
    .eq("meeting_id", meetingId)
    .eq("seq", seq)
    .eq("status", status);
  const { count, error } = await (row.leased_until ? q.eq("leased_until", row.leased_until) : q.is("leased_until", null));
  if (error) throw new Error(`voice: lease: ${error.message}`);
  return count ? { ...row, attempts } : null;
}

async function setStatus(meetingId: string, seq: number, status: string, extra: Record<string, unknown> = {}) {
  const { error } = await db()
    .from("audio_voice_jobs")
    .update({ status, leased_until: null, updated_at: new Date().toISOString(), ...extra })
    .eq("meeting_id", meetingId)
    .eq("seq", seq);
  if (error) console.error(`voice ${meetingId}/${seq}: status: ${error.message}`.slice(0, 200));
}

export type SubmitResult = "submitted" | "busy" | "skipped" | "failed" | "retry";

/** Send a queued chunk to pyannote's /identify. */
export async function submitVoiceJob(meetingId: string, seq: number): Promise<SubmitResult> {
  if (!voiceIdOn()) return "skipped";
  const job = await lease(meetingId, seq, "queued", true);
  if (!job) {
    console.info(`voice ${meetingId}/${seq}: busy (leased or not queued)`);
    return "busy";
  }
  try {
    const { data: chunk, error: ce } = await db()
      .from("meeting_audio_chunks")
      .select("org_id, duration_ms, bytes, uploaded_at")
      .eq("meeting_id", meetingId)
      .eq("seq", seq)
      .maybeSingle();
    if (ce) throw new Error(`chunk: ${ce.message}`);
    if (!chunk?.uploaded_at) {
      console.warn(`voice ${meetingId}/${seq}: no saved chunk`);
      await setStatus(meetingId, seq, "failed");
      return "failed";
    }
    const { data: cands, error: ke } = await db().rpc("voice_candidates", { p_meeting_id: meetingId });
    if (ke) throw new Error(`candidates: ${ke.message}`);
    const voiceprints = ((cands ?? []) as { user_id: string; voiceprint_enc: string }[]).map((c) => ({ label: c.user_id, voiceprint: decrypt(c.voiceprint_enc) }));
    if (!voiceprints.length) {
      console.info(`voice ${meetingId}/${seq}: nobody to match; skipped`);
      await setStatus(meetingId, seq, "skipped");
      return "skipped";
    }
    if (await voiceBlockedToday()) {
      // pyannote refused us earlier today: no call until tomorrow (no retry storm).
      await setStatus(meetingId, seq, "skipped");
      return "skipped";
    }
    // The browser's duration is a claim: bounded by the bytes and 35 s (lib/voice/spend.ts).
    const seconds = chunkSeconds(Number(chunk.duration_ms), Number(chunk.bytes));
    const usd = identifyUsd(seconds, getEnv().PYANNOTE_USD_PER_HOUR!);
    // Reserved and booked in one step before the call: concurrent submits can't overshoot.
    if (!(await reserveVoiceSpend(chunk.org_id as string, usd))) {
      console.warn(`voice ${meetingId}/${seq}: over the daily cap; skipped`);
      await setStatus(meetingId, seq, "skipped");
      return "skipped";
    }
    const { data: signed, error: se } = await db().storage.from(AUDIO_BUCKET).createSignedUrl(audioPath(chunk.org_id as string, meetingId, seq), SIGNED_URL_SECONDS);
    if (se || !signed?.signedUrl) throw new Error(`signed url: ${se?.message ?? "none"}`);
    const webhook = webhookUrl(meetingId, seq);
    const jobId = await startIdentify({ url: signed.signedUrl, voiceprints, webhook });
    // With a webhook, leased a little (it usually comes first); the cron collects after the lease.
    // Without one (a dev machine), the next cron collects it.
    const { error: ue } = await db()
      .from("audio_voice_jobs")
      .update({ status: "submitted", job_id: jobId, billed_seconds: seconds, leased_until: webhook ? new Date(Date.now() + 30_000).toISOString() : null, updated_at: new Date().toISOString() })
      .eq("meeting_id", meetingId)
      .eq("seq", seq);
    if (ue) throw new Error(`mark: ${ue.message}`);
    return "submitted";
  } catch (e) {
    if (refused(e)) {
      // The trial or plan ended, or the key was revoked: quietly failed, labels stay, the admin
      // hears once a day, and nothing more is sent today.
      console.warn(`voice ${meetingId}/${seq}: pyannote refused (${(e as PyannoteError).status}); failed`);
      await setStatus(meetingId, seq, "failed");
      await voiceAccessLost((e as PyannoteError).status);
      return "failed";
    }
    console.error(`voice ${meetingId}/${seq}: submit: ${(e as Error).message}`.slice(0, 300));
    if (job.attempts >= MAX_ATTEMPTS) {
      await setStatus(meetingId, seq, "failed");
      return "failed";
    }
    // The lease runs out and the cron tries again.
    return "retry";
  }
}

export type CollectResult = "applied" | "pending" | "failed" | "unknown" | "stale";

/**
 * Fetch a submitted job's result from pyannote (with our key) and store the turns. `expectJobId`:
 * the webhook's claim, which must be this chunk's job.
 */
export async function collectVoiceJob(meetingId: string, seq: number, expectJobId?: string): Promise<CollectResult> {
  const { data: row, error } = await db().from("audio_voice_jobs").select("meeting_id, seq, job_id, status, attempts, created_at").eq("meeting_id", meetingId).eq("seq", seq).maybeSingle();
  if (error) throw new Error(`voice: job: ${error.message}`);
  const job = row as JobRow | null;
  if (!job || !job.job_id || (expectJobId !== undefined && job.job_id !== expectJobId)) return "unknown";
  if (job.status !== "submitted") return "stale";
  let result;
  try {
    result = await getJob<IdentifyOutput & { billing?: { seconds?: unknown }; duration?: unknown }>(job.job_id);
  } catch (e) {
    if (!refused(e)) throw e;
    console.warn(`voice ${meetingId}/${seq}: pyannote refused (${(e as PyannoteError).status}); failed`);
    await setStatus(meetingId, seq, "failed");
    await voiceAccessLost((e as PyannoteError).status);
    return "failed";
  }
  if (result.status === "failed" || result.status === "canceled") {
    await setStatus(meetingId, seq, "failed");
    return "failed";
  }
  if (result.status !== "succeeded") {
    if (Date.now() - Date.parse(job.created_at) > COLLECT_FOR_MS) {
      await setStatus(meetingId, seq, "failed");
      return "failed";
    }
    return "pending";
  }

  const [{ data: chunk }, { data: meeting }, { data: cands }, { data: prev }] = await Promise.all([
    db().from("meeting_audio_chunks").select("started_at, duration_ms").eq("meeting_id", meetingId).eq("seq", seq).maybeSingle(),
    db().from("meetings").select("started_at").eq("id", meetingId).maybeSingle(),
    db().rpc("voice_candidates", { p_meeting_id: meetingId }),
    db().from("audio_voice_jobs").select("offset_ms").eq("meeting_id", meetingId).eq("status", "done").lt("seq", seq).order("seq", { ascending: false }).limit(5),
  ]);
  if (!chunk || !meeting) {
    await setStatus(meetingId, seq, "failed");
    return "failed";
  }
  const labels = new Set(((cands ?? []) as { user_id: string }[]).map((c) => c.user_id));
  const turns = turnsFromOutput(result.output, labels);
  const chunkStart = Date.parse(chunk.started_at as string);
  const chunkMs = Number(chunk.duration_ms);
  const meetingStart = Date.parse(meeting.started_at as string);
  const near = turns.length ? await linesNear(meetingId, meetingStart, chunkStart - LINE_MARGIN_MS, chunkStart + chunkMs + LINE_MARGIN_MS) : { lines: [], onWall: true };
  const prior = priorShift(((prev ?? []) as { offset_ms: number | null }[]).map((p) => p.offset_ms).reverse());
  // Lines with browser times share the chunk's clock: a narrow search (WALL_SEARCH_MS). A chunk
  // whose lines haven't arrived yet (they land 15–45 s after the audio) gets the prior.
  const shift = chooseShift(chunkStart, turns, near.lines, prior, chunkMs, near.onWall ? WALL_SEARCH_MS : SEARCH_MS);
  const placed = placeTurns(chunkStart, turns, shift);
  const { data: applied, error: ae } = await db().rpc("apply_voice_result", {
    p_meeting_id: meetingId,
    p_seq: seq,
    p_job_id: job.job_id,
    p_offset_ms: shift,
    // pyannote's own billed seconds when its output says (else the budgeted ones stay).
    p_billed_seconds: billedFromOutput(result.output),
    p_turns: placed.map((t, i) => ({
      turn: i,
      user_id: t.userId,
      start_at: new Date(t.startMs).toISOString(),
      end_at: new Date(Math.max(t.startMs, t.endMs)).toISOString(),
      confidence: t.confidence,
    })),
  });
  if (ae) throw new Error(`voice: apply: ${ae.message}`);
  if (applied) console.info(`voice ${meetingId}/${seq}: ${placed.length} turns, shift ${shift} ms`);
  return applied ? "applied" : "stale";
}

/**
 * The meeting's lines around a time window, on the lines' clock; `onWall`: none of them is placed by
 * the meeting's start (an older page's line without a browser time).
 */
async function linesNear(meetingId: string, meetingStartMs: number, fromMs: number, toMs: number): Promise<{ lines: LineTime[]; onWall: boolean }> {
  const iso = (ms: number) => new Date(ms).toISOString();
  const { data, error } = await db()
    .from("segments")
    .select("el_session_id, segment_index, run_index, start_ms, end_ms, wall_start_at")
    .eq("meeting_id", meetingId)
    .or(
      `and(wall_start_at.gte.${iso(fromMs)},wall_start_at.lte.${iso(toMs)}),and(wall_start_at.is.null,start_ms.gte.${Math.max(0, fromMs - meetingStartMs)},start_ms.lte.${Math.max(0, toMs - meetingStartMs)})`,
    )
    .limit(500);
  if (error) throw new Error(`voice: lines: ${error.message}`);
  const rows = (data ?? []) as { el_session_id: string; segment_index: number; run_index: number; start_ms: number; end_ms: number; wall_start_at: string | null }[];
  return {
    lines: rows.map((s) => ({ key: `${s.el_session_id}:${s.segment_index}:${s.run_index}`, ...lineTime(s, meetingStartMs) })),
    onWall: rows.every((s) => Boolean(s.wall_start_at)),
  };
}

/** The 5-minute cron: submit what is queued, collect what pyannote has finished. */
export async function drainVoiceJobs(): Promise<{ submitted: number; applied: number; failed: number }> {
  const done = { submitted: 0, applied: 0, failed: 0 };
  if (!getEnv().PYANNOTE_API_KEY) return done;
  if (voiceIdOn()) {
    const { data: queued, error } = await db().from("audio_voice_jobs").select("meeting_id, seq").eq("status", "queued").or(free()).order("created_at").limit(DRAIN_SUBMIT);
    if (error) console.error(`voice drain: ${error.message}`);
    for (const j of (queued ?? []) as { meeting_id: string; seq: number }[]) {
      const r = await submitVoiceJob(j.meeting_id, j.seq).catch(() => "retry" as const);
      if (r === "submitted") done.submitted++;
      if (r === "failed") done.failed++;
    }
  }
  // Collected even with matching switched off: a job already paid for is not thrown away.
  const { data: open, error: oe } = await db().from("audio_voice_jobs").select("meeting_id, seq").eq("status", "submitted").or(free()).order("created_at").limit(DRAIN_COLLECT);
  if (oe) console.error(`voice drain: ${oe.message}`);
  for (const j of (open ?? []) as { meeting_id: string; seq: number }[]) {
    if (!(await lease(j.meeting_id, j.seq, "submitted"))) continue;
    try {
      const r = await collectVoiceJob(j.meeting_id, j.seq);
      if (r === "applied") done.applied++;
      if (r === "failed") done.failed++;
    } catch (e) {
      console.error(`voice ${j.meeting_id}/${j.seq}: collect: ${(e as Error).message}`.slice(0, 300));
    }
  }
  return done;
}

/** Seconds pyannote billed, if its output says (`billing.seconds` or `duration`); else null. */
export function billedFromOutput(output: unknown): number | null {
  const o = (output ?? {}) as { billing?: { seconds?: unknown }; duration?: unknown };
  const v = typeof o.billing?.seconds === "number" ? o.billing.seconds : typeof o.duration === "number" ? o.duration : null;
  return v !== null && Number.isFinite(v) && v >= 0 && v < 3600 ? Math.ceil(v) : null;
}
