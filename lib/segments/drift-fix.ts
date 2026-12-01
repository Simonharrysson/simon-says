import "server-only";
import { AUDIO_BUCKET, audioPath } from "@/lib/audio/upload";
import { batchUsd, BatchSttError, transcribeBatch } from "@/lib/elevenlabs/batch";
import { devWsOverride } from "@/lib/elevenlabs/token";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { acceptFix, DEFAULT_LANGUAGES, dominantLanguage, driftReason, wordsInWindow, type HeardWord } from "./drift";
import type { SegmentIn } from "./types";

// Drift guard (0087), the server side. The segments route queues the lines of a batch that drifted
// into a language nobody spoke (queueDrift); once the meeting's saved audio covering a line is
// uploaded, repairDrift re-hears those chunks with ElevenLabs' batch model, forced to the
// meeting's dominant language, and replaces the line's text (the original stays in drift_fixes, so
// a fix can be undone). Runs after the response (after()) of the segments and audio routes, and in
// the 5-minute cron for whatever is left. Capped per meeting and by its own daily spend.

/** At most this many lines of one meeting are re-heard (queued rows count, whatever came of them). */
export const MAX_FIXES_PER_MEETING = 20;
/** A claimed row nobody finished within this is free again. */
const LEASE_MS = 120_000;
/** A line whose audio never arrived (the recorder was off, the upload failed) is let go after this. */
const WAIT_FOR_AUDIO_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
/** Rows handled per call: a few batch calls, well inside an after() slot. */
const PER_CALL = 6;
/**
 * A chunk longer than this is not re-heard (the recorder makes ~30 s chunks; uploads allow up to
 * 10 min): the line is skipped rather than paying for minutes of audio to fix one line.
 */
export const MAX_CHUNK_MS = 60_000;
/** The cron's drain stops starting new meetings after this, inside its 300 s function limit. */
const DRAIN_BUDGET_MS = 200_000;

const db = () => supabaseAdmin();

/** The guard may call ElevenLabs: switched on, no kill switch, and never against the dev/e2e fake. */
export function driftFixOn(): boolean {
  const env = getEnv();
  return env.DRIFT_FIX_ENABLED && !env.KILL_SWITCH && !devWsOverride();
}

type Key = Pick<SegmentIn, "elSessionId" | "segmentIndex" | "runIndex">;
const keyOf = (r: { el_session_id: string; segment_index: number; run_index: number }) => `${r.el_session_id}:${r.segment_index}:${r.run_index}`;

/**
 * Queue the drifted lines of an ingested batch. Reads each line back as stored (never trusts the
 * posted text), and stops at the meeting's cap. Returns how many were queued. Never throws.
 */
export async function queueDrift(meetingId: string, rows: (Key & { text: string; lang?: string })[], allowed: readonly string[] = DEFAULT_LANGUAGES): Promise<number> {
  try {
    const drifted = rows.filter((r) => driftReason(r.text, r.lang, allowed));
    if (!drifted.length) return 0;
    const { count, error: ce } = await db().from("drift_fixes").select("*", { count: "exact", head: true }).eq("meeting_id", meetingId);
    if (ce) throw new Error(ce.message);
    const room = MAX_FIXES_PER_MEETING - (count ?? 0);
    if (room <= 0) return 0;
    const sessions = [...new Set(drifted.map((r) => r.elSessionId))];
    const { data: stored, error: se } = await db()
      .from("segments")
      .select("el_session_id, segment_index, run_index, text, lang")
      .eq("meeting_id", meetingId)
      .in("el_session_id", sessions)
      .in("segment_index", [...new Set(drifted.map((r) => r.segmentIndex))]);
    if (se) throw new Error(se.message);
    const wanted = new Set(drifted.map((r) => `${r.elSessionId}:${r.segmentIndex}:${r.runIndex}`));
    const queue = (stored ?? [])
      .filter((s) => wanted.has(keyOf(s)))
      .map((s) => ({ s, reason: driftReason(s.text as string, s.lang as string | null, allowed) }))
      .filter((x) => x.reason)
      .slice(0, room)
      .map(({ s, reason }) => ({
        meeting_id: meetingId,
        el_session_id: s.el_session_id,
        segment_index: s.segment_index,
        run_index: s.run_index,
        reason,
        detected_lang: typeof s.lang === "string" ? s.lang.slice(0, 16) : null,
        original_text: s.text,
      }));
    if (!queue.length) return 0;
    const { error: ie } = await db().from("drift_fixes").upsert(queue, { onConflict: "el_session_id,segment_index,run_index", ignoreDuplicates: true });
    if (ie) throw new Error(ie.message);
    return queue.length;
  } catch (e) {
    console.error(`drift ${meetingId}: queue: ${(e as Error).message}`.slice(0, 300));
    return 0;
  }
}

/** How long the Doc transcript waits for a line being re-heard (then writes whatever there is). */
export const DRIFT_HOLD_MS = 120_000;

/**
 * The meeting's segments (`${el_session_id}:${segment_index}`) the Doc transcript should wait for:
 * queued or being re-heard, queued less than DRIFT_HOLD_MS ago. Empty on any error (never blocks).
 */
export async function heldDriftSegments(meetingId: string, now: Date = new Date()): Promise<Set<string>> {
  const { data, error } = await db()
    .from("drift_fixes")
    .select("el_session_id, segment_index")
    .eq("meeting_id", meetingId)
    .in("status", ["pending", "working"])
    .gt("created_at", new Date(now.getTime() - DRIFT_HOLD_MS).toISOString());
  if (error) {
    console.error(`drift ${meetingId}: held: ${error.message}`.slice(0, 200));
    return new Set();
  }
  return new Set((data ?? []).map((r) => `${r.el_session_id}:${r.segment_index}`));
}

/** Does the meeting have lines waiting? (A cheap check before the audio route schedules work.) */
export async function hasPendingDrift(meetingId: string): Promise<boolean> {
  const { count, error } = await db().from("drift_fixes").select("*", { count: "exact", head: true }).eq("meeting_id", meetingId).in("status", ["pending", "working"]);
  if (error) return false;
  return (count ?? 0) > 0;
}

export interface RepairSummary {
  fixed: number;
  kept: number;
  skipped: number;
  failed: number;
  waiting: number;
}

interface FixRow {
  el_session_id: string;
  segment_index: number;
  run_index: number;
  original_text: string;
  attempts: number;
  created_at: string;
}

interface Chunk {
  seq: number;
  org_id: string;
  started_at: string;
  duration_ms: number;
}

/**
 * Re-hear the meeting's waiting lines whose audio is uploaded. Never throws: a failure is logged,
 * and the row is tried again (up to MAX_ATTEMPTS) by a later call.
 */
export async function repairDrift(meetingId: string, opts: { fetchImpl?: typeof fetch; now?: number } = {}): Promise<RepairSummary> {
  const sum: RepairSummary = { fixed: 0, kept: 0, skipped: 0, failed: 0, waiting: 0 };
  if (!driftFixOn()) return sum;
  const now = opts.now ?? Date.now();
  try {
    const stale = new Date(now - LEASE_MS).toISOString();
    // A lease that ran out on its last attempt (the call died mid-way): give up, never pay again.
    const { error: fe } = await db()
      .from("drift_fixes")
      .update({ status: "failed", done_at: new Date(now).toISOString() })
      .eq("meeting_id", meetingId)
      .eq("status", "working")
      .lt("claimed_at", stale)
      .gte("attempts", MAX_ATTEMPTS);
    if (fe) throw new Error(fe.message);
    const { data: rows, error } = await db()
      .from("drift_fixes")
      .select("el_session_id, segment_index, run_index, original_text, attempts, created_at, status, claimed_at")
      .eq("meeting_id", meetingId)
      .or(`status.eq.pending,and(status.eq.working,claimed_at.lt.${stale})`)
      .lt("attempts", MAX_ATTEMPTS)
      .order("created_at", { ascending: true })
      .limit(PER_CALL);
    if (error) throw new Error(error.message);
    if (!rows?.length) return sum;

    const forced = await meetingLanguage(meetingId);
    // Each chunk is re-heard once per call, for every drifted line in it.
    const heardCache = new Map<number, HeardWord[]>();
    for (const row of rows as (FixRow & { status: string; claimed_at: string | null })[]) {
      // Claim it: only one caller works on a row (the update matches only while it is still free).
      let claim = db()
        .from("drift_fixes")
        .update({ status: "working", attempts: row.attempts + 1, claimed_at: new Date(now).toISOString() })
        .eq("el_session_id", row.el_session_id)
        .eq("segment_index", row.segment_index)
        .eq("run_index", row.run_index)
        .eq("status", row.status);
      claim = row.claimed_at ? claim.eq("claimed_at", row.claimed_at) : claim.is("claimed_at", null);
      const { data: claimed, error: claimError } = await claim.select("el_session_id");
      if (claimError || !claimed?.length) continue;
      const outcome = await repairOne(meetingId, row, forced, now, heardCache, opts.fetchImpl).catch((e: unknown) => {
        console.error(`drift ${meetingId}: ${(e as Error).message}`.slice(0, 300));
        return row.attempts + 1 >= MAX_ATTEMPTS || (e instanceof BatchSttError && (e.status === 401 || e.status === 402 || e.status === 403)) ? "failed" : "retry";
      });
      if (outcome === "retry" || outcome === "waiting") {
        await setStatus(row, { status: "pending", claimed_at: null, ...(outcome === "waiting" ? { attempts: row.attempts } : {}) });
        if (outcome === "waiting") sum.waiting++;
        continue;
      }
      if (outcome === "failed") await setStatus(row, { status: "failed", done_at: new Date(now).toISOString() });
      sum[outcome]++;
    }
  } catch (e) {
    console.error(`drift ${meetingId}: repair: ${(e as Error).message}`.slice(0, 300));
  }
  return sum;
}

type Outcome = "fixed" | "kept" | "skipped" | "failed" | "retry" | "waiting";

async function repairOne(
  meetingId: string,
  row: FixRow,
  forced: { lang: string; allowed: readonly string[] },
  now: number,
  heardCache: Map<number, HeardWord[]>,
  fetchImpl?: typeof fetch,
): Promise<Outcome> {
  const { data: seg, error } = await db()
    .from("segments")
    .select("text, start_ms, end_ms, wall_start_at")
    .eq("el_session_id", row.el_session_id)
    .eq("segment_index", row.segment_index)
    .eq("run_index", row.run_index)
    .maybeSingle();
  if (error) throw new Error(`segment: ${error.message}`);
  const done = (status: "kept" | "skipped") => setStatus(row, { status, done_at: new Date(now).toISOString() }).then(() => status);
  // Gone, or changed since it was queued (never overwrite someone else's text), or no wall time.
  if (!seg || seg.text !== row.original_text || !seg.wall_start_at) return done("skipped");

  const lineStart = Date.parse(seg.wall_start_at as string);
  const lineEnd = lineStart + Math.max(0, Number(seg.end_ms) - Number(seg.start_ms));
  const { data: chunkRows, error: cErr } = await db()
    .from("meeting_audio_chunks")
    .select("seq, org_id, started_at, duration_ms")
    .eq("meeting_id", meetingId)
    .not("uploaded_at", "is", null)
    .gte("started_at", new Date(lineStart - 11 * 60_000).toISOString())
    .lte("started_at", new Date(lineEnd).toISOString())
    .order("seq", { ascending: true });
  if (cErr) throw new Error(`chunks: ${cErr.message}`);
  const chunks = ((chunkRows ?? []) as Chunk[]).filter((c) => {
    const s = Date.parse(c.started_at);
    return s <= lineEnd && s + c.duration_ms >= lineStart;
  });
  const coveredTo = Math.max(0, ...chunks.map((c) => Date.parse(c.started_at) + c.duration_ms));
  if (!chunks.length || coveredTo < lineEnd) {
    // The audio for (the end of) the line isn't uploaded yet: wait for it, but not forever.
    return now - Date.parse(row.created_at) > WAIT_FOR_AUDIO_MS ? done("skipped") : "waiting";
  }

  // An oversized chunk (a browser claiming minutes): not worth re-hearing for one line.
  if (chunks.some((c) => c.duration_ms > MAX_CHUNK_MS)) return done("skipped");
  // Pay only for chunks not already re-heard in this call, billed from their real length.
  const fresh = chunks.filter((c) => !heardCache.has(c.seq));
  const seconds = fresh.reduce((s, c) => s + Math.max(1, c.duration_ms / 1000), 0);
  const usd = fresh.length ? batchUsd(seconds) : 0;
  if (fresh.length) {
    const env = getEnv();
    const { data: ok, error: rErr } = await db().rpc("reserve_drift_spend", {
      p_org_id: fresh[0].org_id,
      p_usd: usd,
      p_drift_cap: env.DRIFT_DAILY_USD,
      p_global_cap: env.GLOBAL_DAILY_USD,
    });
    if (rErr) throw new Error(`spend: ${rErr.message}`);
    if (ok !== true) return done("skipped");
  }

  const heard: string[] = [];
  for (const c of chunks) {
    let words = heardCache.get(c.seq);
    if (!words) {
      const { data: blob, error: dErr } = await db().storage.from(AUDIO_BUCKET).download(audioPath(c.org_id, meetingId, c.seq));
      if (dErr || !blob) throw new Error(`download ${c.seq}: ${dErr?.message ?? "empty"}`);
      words = (await transcribeBatch(blob, forced.lang, fetchImpl)).words;
      heardCache.set(c.seq, words);
    }
    heard.push(...wordsInWindow(words, Date.parse(c.started_at), lineStart, lineEnd));
  }
  const text = acceptFix(row.original_text, heard.join(" "), forced.lang, forced.allowed);
  if (!text) {
    await setStatus(row, { status: "kept", forced_lang: forced.lang, usd, done_at: new Date(now).toISOString() });
    return "kept";
  }
  // Only while the line still says what was queued (a merge or a later write wins).
  const { data: updated, error: uErr } = await db()
    .from("segments")
    .update({ text, corrected_at: new Date(now).toISOString() })
    .eq("el_session_id", row.el_session_id)
    .eq("segment_index", row.segment_index)
    .eq("run_index", row.run_index)
    .eq("text", row.original_text)
    .select("el_session_id");
  if (uErr) throw new Error(`apply: ${uErr.message}`);
  if (!updated?.length) {
    await setStatus(row, { status: "kept", forced_lang: forced.lang, usd, done_at: new Date(now).toISOString() });
    return "kept";
  }
  await setStatus(row, { status: "fixed", new_text: text, forced_lang: forced.lang, usd, done_at: new Date(now).toISOString() });
  return "fixed";
}

async function setStatus(row: Pick<FixRow, "el_session_id" | "segment_index" | "run_index">, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db()
    .from("drift_fixes")
    .update(patch)
    .eq("el_session_id", row.el_session_id)
    .eq("segment_index", row.segment_index)
    .eq("run_index", row.run_index);
  if (error) throw new Error(`status: ${error.message}`);
}

/**
 * The language to re-hear in: the meeting's dominant one over its recent lines, else the förening's
 * Mötesspråk when it names one, else Swedish.
 */
async function meetingLanguage(meetingId: string): Promise<{ lang: string; allowed: readonly string[] }> {
  const [{ data: recent }, { data: meeting }] = await Promise.all([
    db().from("segments").select("text, lang").eq("meeting_id", meetingId).order("created_at", { ascending: false }).limit(40),
    db().from("meetings").select("org_id").eq("id", meetingId).maybeSingle(),
  ]);
  const { data: org } = meeting?.org_id
    ? await db().from("orgs").select("meeting_language").eq("id", meeting.org_id as string).maybeSingle()
    : { data: null };
  const setting = (org as { meeting_language?: unknown } | null)?.meeting_language;
  const fallback = setting === "en" || setting === "sv" ? setting : "sv";
  const lines = ((recent ?? []) as { text: string; lang: string | null }[]).reverse();
  return { lang: dominantLanguage(lines, fallback), allowed: DEFAULT_LANGUAGES };
}

/** The cron's pass: every meeting with lines waiting (a few per meeting). Never throws. */
export async function drainDrift(opts: { budgetMs?: number; fetchImpl?: typeof fetch } = {}): Promise<RepairSummary> {
  const total: RepairSummary = { fixed: 0, kept: 0, skipped: 0, failed: 0, waiting: 0 };
  if (!driftFixOn()) return total;
  const { data, error } = await db().from("drift_fixes").select("meeting_id").in("status", ["pending", "working"]).limit(200);
  if (error) {
    console.error(`drift drain: ${error.message}`.slice(0, 200));
    return total;
  }
  const started = Date.now();
  for (const id of [...new Set((data ?? []).map((r) => r.meeting_id as string))].slice(0, 20)) {
    // Inside the cron's 300 s: no new meeting after DRAIN_BUDGET_MS (the rest waits for the next run).
    if (Date.now() - started > (opts.budgetMs ?? DRAIN_BUDGET_MS)) break;
    const s = await repairDrift(id, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
    for (const k of Object.keys(total) as (keyof RepairSummary)[]) total[k] += s[k];
  }
  return total;
}
