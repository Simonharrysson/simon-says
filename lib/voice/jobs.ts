import "server-only";
import { AUDIO_BUCKET, audioPath } from "@/lib/audio/upload";
import { decrypt } from "@/lib/crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { decodeWebmOpus } from "./audio/decode";
import { embed } from "./embed";
import { voiceIdOn } from "./on";

export { voiceIdOn };
import { bestTurn, capLines, cutLine, linesForChunk, type Candidate, type PlacedAudio, type ScoredLine } from "./pick";
import { decodeVoiceprint, VOICE_MODEL } from "./score";
import type { VoiceTurn } from "./align";

// Röster's pipeline (0081, 0106), all in our own functions (Stockholm), with nothing sent anywhere.
// The audio upload route queues one job per saved chunk when the meeting has anyone enrolled on the
// current model. A chunk is scored once its lines are in (they land 15–45 s after the audio):
// LINES_WAIT_MS after it ends. The upload of a later chunk scores the ready ones right after its
// response (after()); the cron (/api/cron/voice, every minute) takes whatever is left, and once the
// meeting has ended, scores again any chunk that got more lines since.
//
// Scoring a chunk: decode it (and the next one, for a line that runs into it), cut each of its lines
// (with a browser time, ≥ 1.5 s) by time, embed it and store the closest enrolled voice at or above
// the suggestion bar as one turn spanning the line (apply_voice_lines: the chunk's turns replaced,
// only for people whose voiceprint is of this model).

/** A chunk is scored this long after it ends: its lines are in by then. */
export const LINES_WAIT_MS = 60_000;
/** After the meeting's end, the late-lines pass waits this long (the last lines are written). */
const FINAL_WAIT_MS = 2 * 60_000;
/** A job lease: no second run of the same chunk within this. */
const LEASE_MS = 120_000;
/** Tries before a chunk is given up (counted when a run starts, so a run that crashes or times out
 *  counts too); the after-meeting pass counts its own. */
export const MAX_ATTEMPTS = 3;
/** A chunk is only started with at least this much of the call's budget left (a capped chunk,
 *  pick.ts MAX_SCORED_MS_PER_CHUNK, takes ~10 s on one vCPU). */
const CHUNK_RESERVE_MS = 15_000;
/** How long one call may spend scoring (the upload's after() and the cron share the budget idea). */
export const AFTER_BUDGET_MS = 40_000;
export const CRON_BUDGET_MS = 240_000;

const db = () => supabaseAdmin();

/**
 * Queue a job for a saved chunk, only when someone in the meeting's org has a voiceprint of the
 * current model (no one to match: no job, no work). True when a job is queued (now or before).
 */
export async function enqueueVoiceJob(meetingId: string, seq: number): Promise<boolean> {
  if (!voiceIdOn()) return false;
  const { data: n, error } = await db().rpc("voice_candidate_count_for", { p_meeting_id: meetingId, p_model: VOICE_MODEL });
  if (error) throw new Error(`voice: candidates: ${error.message}`);
  if (!n) return false;
  const { error: ie } = await db().from("audio_voice_jobs").upsert({ meeting_id: meetingId, seq }, { onConflict: "meeting_id,seq", ignoreDuplicates: true });
  if (ie) throw new Error(`voice: queue: ${ie.message}`);
  return true;
}

interface JobRow {
  meeting_id: string;
  seq: number;
  status: string;
  attempts: number;
  final_attempts: number;
  leased_until: string | null;
  /** The lease this run holds (its leased_until): release only while it still has it. */
  lease?: string;
}

type Pass = "queued" | "done";
const triesOf = (pass: Pass) => (pass === "queued" ? "attempts" : "final_attempts");

/**
 * Take a job's lease for a pass (queued: the first run; done: the after-meeting pass) and count the
 * try. Null: someone else has it, it moved on, or it has had its MAX_ATTEMPTS (then it is given up
 * here: a chunk that crashes the function every time never blocks the others). A compare-and-set
 * on the lease it had (counted, not returned: PostgREST would filter the returned row by the old
 * lease and hide a successful update).
 */
async function lease(meetingId: string, seq: number, pass: Pass): Promise<JobRow | null> {
  const { data: cur, error: ce } = await db()
    .from("audio_voice_jobs")
    .select("meeting_id, seq, status, attempts, final_attempts, leased_until")
    .eq("meeting_id", meetingId)
    .eq("seq", seq)
    .maybeSingle();
  if (ce) throw new Error(`voice: lease: ${ce.message}`);
  const row = cur as JobRow | null;
  if (!row || row.status !== pass) return null;
  if (row.leased_until && Date.parse(row.leased_until) > Date.now()) return null;
  const col = triesOf(pass);
  if (row[col] >= MAX_ATTEMPTS) {
    await giveUp(meetingId, seq, pass);
    return null;
  }
  const tries = row[col] + 1;
  const token = new Date(Date.now() + LEASE_MS).toISOString();
  const q = db()
    .from("audio_voice_jobs")
    .update({ leased_until: token, updated_at: new Date().toISOString(), [col]: tries }, { count: "exact" })
    .eq("meeting_id", meetingId)
    .eq("seq", seq)
    .eq("status", pass);
  const { count, error } = await (row.leased_until ? q.eq("leased_until", row.leased_until) : q.is("leased_until", null));
  if (error) throw new Error(`voice: lease: ${error.message}`);
  return count ? { ...row, [col]: tries, lease: token } : null;
}

/** Give a chunk up: the first run marks it failed; the after-meeting pass keeps its result. */
async function giveUp(meetingId: string, seq: number, pass: Pass) {
  if (pass === "queued") await setStatus(meetingId, seq, "failed");
  else await setStatus(meetingId, seq, "done", { final_at: new Date().toISOString() });
}

/**
 * Hand the lease back, only while this run still holds it (a run past its lease may have lost the
 * chunk to another). `refund`: the try is not counted (out of time: nothing went wrong).
 */
async function release(job: JobRow, pass: Pass, refund: boolean) {
  const col = triesOf(pass);
  if (!job.lease) return;
  const { error } = await db()
    .from("audio_voice_jobs")
    .update({ leased_until: null, updated_at: new Date().toISOString(), ...(refund ? { [col]: Math.max(0, job[col] - 1) } : {}) })
    .eq("meeting_id", job.meeting_id)
    .eq("seq", job.seq)
    .eq("leased_until", job.lease);
  if (error) console.error(`voice ${job.meeting_id}/${job.seq}: release: ${error.message}`.slice(0, 200));
}

async function setStatus(meetingId: string, seq: number, status: string, extra: Record<string, unknown> = {}) {
  const { error } = await db()
    .from("audio_voice_jobs")
    .update({ status, leased_until: null, updated_at: new Date().toISOString(), ...extra })
    .eq("meeting_id", meetingId)
    .eq("seq", seq);
  if (error) console.error(`voice ${meetingId}/${seq}: status: ${error.message}`.slice(0, 200));
}

interface Chunk {
  seq: number;
  org_id: string;
  started_at: string;
  duration_ms: number;
  uploaded_at: string | null;
}

/** The candidates: enrolled members on this model, voiceprints decrypted (never logged). */
async function candidates(meetingId: string): Promise<Candidate[]> {
  const { data, error } = await db().rpc("voice_candidates_for", { p_meeting_id: meetingId, p_model: VOICE_MODEL });
  if (error) throw new Error(`candidates: ${error.message}`);
  const out: Candidate[] = [];
  for (const c of (data ?? []) as { user_id: string; voiceprint_enc: string }[]) {
    const print = decodeVoiceprint(decrypt(c.voiceprint_enc));
    if (print) out.push({ userId: c.user_id, print });
  }
  return out;
}

async function decodeChunk(c: Chunk, meetingId: string): Promise<PlacedAudio | null> {
  if (!c.uploaded_at) return null;
  const { data, error } = await db().storage.from(AUDIO_BUCKET).download(audioPath(c.org_id, meetingId, c.seq));
  if (error || !data) throw new Error(`download ${c.seq}: ${error?.message ?? "none"}`);
  const pcm = await decodeWebmOpus(new Uint8Array(await data.arrayBuffer()));
  return pcm ? { startMs: Date.parse(c.started_at), pcm } : null;
}

/** The lines a chunk scores, read fresh (with a browser time, starting inside it). */
async function chunkLines(meetingId: string, c: { started_at: string; duration_ms: number }): Promise<ScoredLine[]> {
  const from = Date.parse(c.started_at);
  const to = from + Number(c.duration_ms);
  const { data, error } = await db()
    .from("segments")
    .select("el_session_id, segment_index, run_index, start_ms, end_ms, wall_start_at")
    .eq("meeting_id", meetingId)
    .gte("wall_start_at", new Date(from).toISOString())
    .lt("wall_start_at", new Date(to).toISOString())
    .limit(500);
  if (error) throw new Error(`lines: ${error.message}`);
  return linesForChunk(from, to - from, (data ?? []) as Parameters<typeof linesForChunk>[2]);
}

export type ScoreResult = "done" | "skipped" | "failed" | "retry" | "busy";

/**
 * Score one chunk's lines (a leased job: `status` queued for the first run, done for the
 * after-meeting pass) and store the result. At most pick.ts's capped lines; past `deadline` it
 * stops between lines and hands the chunk back untouched. Logs counts and times only, never audio,
 * text or who.
 */
export async function scoreChunk(meetingId: string, seq: number, opts: { final?: boolean; status?: Pass; deadline?: number } = {}): Promise<ScoreResult> {
  const pass = opts.status ?? "queued";
  const job = await lease(meetingId, seq, pass);
  if (!job) return "busy";
  const t0 = performance.now();
  try {
    const { data: rows, error: ce } = await db()
      .from("meeting_audio_chunks")
      .select("seq, org_id, started_at, duration_ms, uploaded_at")
      .eq("meeting_id", meetingId)
      .in("seq", [seq, seq + 1]);
    if (ce) throw new Error(`chunk: ${ce.message}`);
    const chunk = ((rows ?? []) as Chunk[]).find((r) => r.seq === seq);
    if (!chunk?.uploaded_at) {
      await giveUp(meetingId, seq, pass);
      return "failed";
    }
    const cands = await candidates(meetingId);
    if (!cands.length) {
      await setStatus(meetingId, seq, pass === "queued" ? "skipped" : "done", pass === "queued" ? {} : { final_at: new Date().toISOString() });
      return "skipped";
    }
    const all = await chunkLines(meetingId, chunk);
    const lines = capLines(all);
    const turns: VoiceTurn[] = [];
    if (lines.length) {
      const audio: PlacedAudio[] = [];
      const own = await decodeChunk(chunk, meetingId);
      if (!own) throw new Error("decode: not a readable chunk");
      audio.push(own);
      const chunkEnd = Date.parse(chunk.started_at) + Number(chunk.duration_ms);
      const next = ((rows ?? []) as Chunk[]).find((r) => r.seq === seq + 1);
      if (next && lines.some((l) => l.endMs > chunkEnd)) {
        // The next chunk only lends the end of a line: if it can't be read, those lines are cut
        // to what this chunk holds (logged, not fatal).
        const more = await decodeChunk(next, meetingId).catch((e: Error) => {
          console.error(`voice ${meetingId}/${seq}: next chunk: ${e.message}`.slice(0, 200));
          return null;
        });
        if (more) audio.push(more);
      }
      for (const line of lines) {
        if (opts.deadline && Date.now() > opts.deadline) {
          await release(job, pass, true);
          console.info(`voice ${meetingId}/${seq}: out of time after ${turns.length} voices, handed back`);
          return "retry";
        }
        const pcm = cutLine(audio, line);
        if (!pcm) continue;
        const t = bestTurn(line, await embed(pcm), cands);
        if (t) turns.push(t);
      }
    }
    const { data: applied, error: ae } = await db().rpc("apply_voice_lines", {
      p_meeting_id: meetingId,
      p_seq: seq,
      p_model: VOICE_MODEL,
      // Every line counted (also those over the cap): the after-meeting pass looks for new ones.
      p_lines_seen: all.length,
      p_final: Boolean(opts.final),
      p_turns: turns.map((t, i) => ({
        turn: i,
        user_id: t.userId,
        start_at: new Date(t.startMs).toISOString(),
        end_at: new Date(t.endMs).toISOString(),
        confidence: t.confidence,
        line_key: t.lineKey ?? null,
      })),
    });
    if (ae) throw new Error(`apply: ${ae.message}`);
    console.info(`voice ${meetingId}/${seq}: ${lines.length}/${all.length} lines, ${turns.length} voices, ${Math.round(performance.now() - t0)} ms${opts.final ? " (late lines)" : ""}${applied ? "" : " (not applied)"}`);
    if (applied) return "done";
    // Refused: the job went with its meeting, was given up, or the after-meeting pass already wrote
    // a newer result. Nothing failed here: the lease is handed back.
    await release(job, pass, false);
    return "skipped";
  } catch (e) {
    console.error(`voice ${meetingId}/${seq}: ${(e as Error).message}`.slice(0, 300));
    if (job[triesOf(pass)] >= MAX_ATTEMPTS) {
      await giveUp(meetingId, seq, pass);
      return "failed";
    }
    return "retry"; // the lease runs out and the cron tries again
  }
}

/** Queued chunks (of one meeting, or all) whose lines are in: uploaded LINES_WAIT_MS ago or more
 *  by the server's clock, oldest first, never one that has had its tries. */
async function readyChunks(meetingId: string | null, limit: number): Promise<{ meeting_id: string; seq: number }[]> {
  const { data, error } = await db().rpc("voice_ready_jobs", {
    p_meeting_id: meetingId,
    p_uploaded_before: new Date(Date.now() - LINES_WAIT_MS).toISOString(),
    p_max_attempts: MAX_ATTEMPTS,
    p_limit: limit,
  });
  if (error) throw new Error(`voice: ready: ${error.message}`);
  return (data ?? []) as { meeting_id: string; seq: number }[];
}

/** Right after a chunk's upload (after()): score this meeting's chunks whose lines are in. */
export async function scoreReadyChunks(meetingId: string, budgetMs = AFTER_BUDGET_MS): Promise<number> {
  if (!voiceIdOn()) return 0;
  const until = Date.now() + budgetMs;
  let n = 0;
  for (const j of await readyChunks(meetingId, 5)) {
    if (Date.now() > until - CHUNK_RESERVE_MS) break;
    if ((await scoreChunk(j.meeting_id, j.seq, { deadline: until })) === "done") n++;
  }
  return n;
}

/**
 * The cron: ready chunks of every meeting, then the after-meeting pass for meetings that ended: a
 * chunk whose lines grew since it was scored is scored again, once.
 */
export async function drainVoiceJobs(budgetMs = CRON_BUDGET_MS): Promise<{ scored: number; rescored: number; failed: number }> {
  const done = { scored: 0, rescored: 0, failed: 0 };
  if (!voiceIdOn()) return done;
  const until = Date.now() + budgetMs;
  // Jobs that have had their tries get their final state (the pickers below already skip them).
  const { error: ge } = await db().rpc("voice_give_up_jobs", { p_max_attempts: MAX_ATTEMPTS });
  if (ge) console.error(`voice drain: give up: ${ge.message}`.slice(0, 200));
  for (const j of await readyChunks(null, 100)) {
    if (Date.now() > until - CHUNK_RESERVE_MS) return done;
    const r = await scoreChunk(j.meeting_id, j.seq, { deadline: until }).catch(() => "retry" as const);
    if (r === "done") done.scored++;
    if (r === "failed") done.failed++;
  }
  // Late lines: done chunks of meetings that ended a little while ago, not yet checked.
  const { data: rows, error } = await db().rpc("voice_late_jobs", {
    p_ended_before: new Date(Date.now() - FINAL_WAIT_MS).toISOString(),
    p_max_attempts: MAX_ATTEMPTS,
    p_limit: 300,
  });
  if (error) {
    console.error(`voice drain: late lines: ${error.message}`.slice(0, 200));
    return done;
  }
  for (const r of (rows ?? []) as { meeting_id: string; seq: number; lines_seen: number | null; started_at: string; duration_ms: number }[]) {
    if (Date.now() > until - CHUNK_RESERVE_MS) break;
    const lines = await chunkLines(r.meeting_id, r).catch(() => null);
    if (lines === null) continue;
    if (lines.length > (r.lines_seen ?? 0)) {
      const res = await scoreChunk(r.meeting_id, r.seq, { final: true, status: "done", deadline: until }).catch(() => "retry" as const);
      if (res === "done") done.rescored++;
    } else {
      await setStatus(r.meeting_id, r.seq, "done", { final_at: new Date().toISOString() });
    }
  }
  return done;
}
