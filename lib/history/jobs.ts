import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadOverviewInput } from "@/lib/dashboard/load";
import { recordClaudeUsage } from "@/lib/db/claude-usage";
import type { NotesClient, NotesUsage } from "@/lib/notes/engine";
import { buildBatchRequest, countsOf, itemIdOf, readBatchResult, type BatchClient } from "./batch";
import { digestGoals } from "./digest";
import { MAX_HISTORY_CHARS, mergeHistory, ownHistory, splitForApproval } from "./digest-input";
import { protocolDate } from "./extract-prompt";
import type { BatchCounts, ItemState, ItemView, JobProposal, JobStatus, JobView } from "./progress";
import { loadImportedHistory, viewerIn } from "./store";
import type { HistoryMeeting } from "./types";
import type { GoalTier, ImportAudience } from "./audience";

// Protocol import jobs (0036). Every function takes the SERVICE-ROLE client: the routes check
// that the caller is an admin of the förening first; the cron has no user at all.
//
// A batch job moves running → (canceling →) [results saved] → digesting → done, one step per
// call of advanceJob, so each step fits one request:
//   - poll (cheap, also from the status request, at most every POLL_MS): Anthropic's
//     request_counts onto the job;
//   - when the batch has ended: under the job's lease, every result is read, cleaned exactly as
//     on the direct path (cleanExtraction: labels filtered, lines cut) and saved
//     with save_history_protocol_as; the item row's transition out of 'reading' is the
//     idempotency point (a result is saved and billed once even if two workers overlap after a
//     lease expired), and usage is recorded on the org once, at half price;
//   - digesting (cron only: up to ~4 minutes): ONE goals digest over the whole history, stored
//     on the job as the proposal the admin opens. Nothing else stores a proposal.

export const POLL_MS = 20_000;
const SAVE_LEASE_S = 240;
const DIGEST_LEASE_S = 300;

interface JobRow {
  id: string;
  org_id: string;
  created_by: string | null;
  mode: "direct" | "batch";
  status: JobStatus;
  via_listing: boolean;
  /** Who reads what the job saves (0082); null on a job from before it (the legacy rule). */
  audience: ImportAudience | null;
  total: number;
  estimate_usd: number | string;
  cost_usd: number | string;
  batch_id: string | null;
  counts: BatchCounts | null;
  polled_at: string | null;
  poll_errors: number;
  proposal: JobProposal | null;
  proposal_error: string | null;
  failure: string | null;
  created_at: string;
  ended_at: string | null;
  finished_at: string | null;
  seen_at: string | null;
}

interface ItemRow {
  id: number;
  position: number;
  drive_file_id: string;
  section: number;
  sections: number;
  label: string;
  state: ItemState;
  reason: string | null;
  heading_date: string | null;
  date_inferred: boolean;
  file_date: string | null;
  protocol_id: string | null;
  meeting_date: string | null;
  date_from: "doc" | "file" | "admin" | null;
  attempts: number;
  started_at: string | null;
  finished_at: string | null;
}

const JOB_COLUMNS =
  "id, org_id, created_by, mode, status, via_listing, audience, total, estimate_usd, cost_usd, batch_id, counts, polled_at, poll_errors, proposal, proposal_error, failure, created_at, ended_at, finished_at, seen_at";
const ITEM_COLUMNS =
  "id, position, drive_file_id, section, sections, label, state, reason, heading_date, date_inferred, file_date, protocol_id, meeting_date, date_from, attempts, started_at, finished_at";

export async function loadJob(db: SupabaseClient, jobId: string): Promise<JobRow | null> {
  const { data, error } = await db.from("history_import_jobs").select(JOB_COLUMNS).eq("id", jobId).maybeSingle();
  if (error) throw new Error(`import job: ${error.message}`);
  return (data as JobRow | null) ?? null;
}

export async function loadItems(db: SupabaseClient, jobId: string): Promise<ItemRow[]> {
  const { data, error } = await db.from("history_import_items").select(ITEM_COLUMNS).eq("job_id", jobId).order("position");
  if (error) throw new Error(`import items: ${error.message}`);
  return (data ?? []) as ItemRow[];
}

export function toView(job: JobRow, items: ItemRow[]): JobView {
  return {
    id: job.id,
    mode: job.mode,
    status: job.status,
    total: job.total,
    createdAt: job.created_at,
    endedAt: job.ended_at,
    finishedAt: job.finished_at,
    estimateUsd: Number(job.estimate_usd),
    costUsd: Number(job.cost_usd),
    counts: job.counts,
    items: items.map(
      (i): ItemView => ({
        id: i.id,
        label: i.label,
        docId: i.drive_file_id,
        section: i.section,
        sections: i.sections,
        state: i.state,
        reason: i.reason,
        protocolId: i.protocol_id,
        date: i.meeting_date,
        dateFrom: i.date_from,
        startedAt: i.started_at,
        finishedAt: i.finished_at,
      }),
    ),
    proposal: job.proposal,
    proposalError: job.proposal_error,
    failure: job.failure,
    audience: job.audience,
  };
}

/**
 * The job as `viewerId` (an admin of its org) sees it: a goals proposal made for another user's
 * own tier (0082, from their "Bara jag" imports) is left out.
 */
export async function jobView(db: SupabaseClient, jobId: string, viewerId: string): Promise<JobView | null> {
  const job = await loadJob(db, jobId);
  if (!job) return null;
  const view = toView(job, await loadItems(db, jobId));
  const tier = view.proposal?.tier;
  return tier && tier.startsWith("user:") && tier !== `user:${viewerId}` ? { ...view, proposal: null } : view;
}

/** The job the Översikt shows: one still open, else the latest finished one the admin has not closed. */
export async function currentJobId(db: SupabaseClient, orgId: string): Promise<string | null> {
  const { data, error } = await db
    .from("history_import_jobs")
    .select("id, status, seen_at")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(`import job: ${error.message}`);
  const row = (data ?? [])[0] as { id: string; status: JobStatus; seen_at: string | null } | undefined;
  return row && !row.seen_at ? row.id : null;
}

// ---------------------------------------------------------------------------------------------
// Creating

/** One meeting of the pick, as the routes hand it over. */
export interface NewItem {
  docId: string;
  section: number;
  sections: number;
  label: string;
  /** Skipped before sending (own Doc, empty, too long …). */
  skip?: string;
  /** Batch only: the text to send (never stored) and what the cron needs for the date. */
  part?: { title: string; text: string; date: string | null; dateInferred: boolean };
  fileDate?: string | null;
}

export type CreateResult = { ok: true; jobId: string } | { ok: false; error: "busy" | "rate_limited" | "spend" | "submit" | "error" };

async function insertJob(
  db: SupabaseClient,
  input: { orgId: string; userId: string; mode: "direct" | "batch"; viaListing: boolean; audience: ImportAudience; estimateUsd: number; spendRoom: number; items: NewItem[] },
): Promise<CreateResult> {
  const { data, error } = await db.rpc("create_history_import_job", {
    p_org_id: input.orgId,
    p_created_by: input.userId,
    p_mode: input.mode,
    p_via_listing: input.viaListing,
    p_estimate_usd: Math.round(input.estimateUsd * 10_000) / 10_000,
    p_spend_room: Math.max(0, Math.round(input.spendRoom * 10_000) / 10_000),
    p_items: input.items.map((i) => ({
      drive_file_id: i.docId,
      section: i.section,
      sections: i.sections,
      label: i.label.slice(0, 240) || "Dokument",
      ...(i.skip ? { state: "skipped", reason: i.skip } : {}),
      ...(i.part ? { heading_date: i.part.date ?? "", date_inferred: i.part.dateInferred } : {}),
      ...(i.fileDate ? { file_date: i.fileDate } : {}),
    })),
  });
  if (error) {
    const code = error.hint ?? error.message;
    if (code === "busy" || code === "rate_limited" || code === "spend") return { ok: false, error: code };
    console.error(`import job: create: ${error.message}`.slice(0, 200));
    return { ok: false, error: "error" };
  }
  const jobId = data as string;
  // The audience before anything is read (0082). Never a job without it: one that cannot be
  // marked is failed at once (its items never run, the cron never saves for it).
  const { error: audienceError } = await db.from("history_import_jobs").update({ audience: input.audience }).eq("id", jobId);
  if (audienceError) {
    console.error(`import job: audience: ${audienceError.message}`.slice(0, 200));
    const now = new Date().toISOString();
    await db.from("history_import_items").update({ state: "skipped", reason: "error", finished_at: now }).eq("job_id", jobId).in("state", ["waiting", "reading"]);
    await db.from("history_import_jobs").update({ status: "failed", failure: "error", finished_at: now }).eq("id", jobId);
    return { ok: false, error: "error" };
  }
  return { ok: true, jobId };
}

/** A direct job: the browser drives the items (no Doc is read here). */
export function createDirectJob(db: SupabaseClient, input: { orgId: string; userId: string; viaListing: boolean; audience: ImportAudience; estimateUsd: number; items: NewItem[] }) {
  return insertJob(db, { ...input, mode: "direct", spendRoom: 0 });
}

/**
 * A batch job: the job and its items are written first (the claim on the 500 per 24 h and on the
 * day's spend room), then ONE Anthropic batch with every sendable meeting is created. If that
 * fails, the job is marked failed and no longer counts. The text in `part` is sent and dropped.
 */
export async function createBatchJob(
  db: SupabaseClient,
  client: BatchClient,
  input: { orgId: string; userId: string; viaListing: boolean; audience: ImportAudience; estimateUsd: number; spendRoom: number; items: NewItem[] },
): Promise<CreateResult> {
  const created = await insertJob(db, { ...input, mode: "batch" });
  if (!created.ok) return created;
  const jobId = created.jobId;
  const rows = await loadItems(db, jobId);
  const requests = rows.flatMap((r) => {
    const part = r.state === "waiting" ? input.items[r.position]?.part : undefined;
    return part ? [buildBatchRequest(r.id, part)] : [];
  });
  let batchId: string | null = null;
  try {
    if (!requests.length) throw new Error("nothing to send");
    const batch = await client.messages.batches.create({ requests });
    batchId = batch.id;
    const now = new Date().toISOString();
    await must(db.from("history_import_jobs").update({ batch_id: batch.id, counts: countsOf(batch), polled_at: now }).eq("id", jobId));
    await must(db.from("history_import_items").update({ state: "reading", started_at: now }).eq("job_id", jobId).eq("state", "waiting"));
    console.info(`import job: batch of ${requests.length} submitted`);
    return { ok: true, jobId };
  } catch (err) {
    console.error(`import job: submit: ${(err as Error).message}`.slice(0, 200));
    // The batch exists but the job could not record it: stop it, so nothing runs unseen.
    if (batchId) await Promise.resolve(client.messages.batches.cancel(batchId)).catch((e: Error) => console.error(`import job: cancel orphan: ${e.message}`.slice(0, 200)));
    const now = new Date().toISOString();
    await db.from("history_import_items").update({ state: "failed", reason: "error", finished_at: now }).eq("job_id", jobId).eq("state", "waiting");
    await db.from("history_import_jobs").update({ status: "failed", failure: "submit", finished_at: now }).eq("id", jobId);
    return { ok: false, error: "submit" };
  }
}

async function must<T extends { error: { message: string } | null }>(q: PromiseLike<T>): Promise<T> {
  const res = await q;
  if (res.error) throw new Error(res.error.message);
  return res;
}

// ---------------------------------------------------------------------------------------------
// Advancing a batch job

/** The lease token, or null when another worker holds the job. */
async function lease(db: SupabaseClient, jobId: string, seconds: number): Promise<string | null> {
  const { data, error } = await db.rpc("lease_history_import_job", { p_job_id: jobId, p_seconds: seconds });
  if (error) throw new Error(`import job: lease: ${error.message}`);
  return typeof data === "string" ? data : null;
}

/** Gives the lease back, only by its holder (a slower worker whose lease expired cannot). */
async function release(db: SupabaseClient, jobId: string, token: string): Promise<void> {
  const { error } = await db.rpc("release_history_import_job", { p_job_id: jobId, p_token: token });
  if (error) console.error(`import job: release: ${error.message}`.slice(0, 200));
}

/** After this many failed polls in a row (about an hour of cron runs) the job fails. */
export const MAX_POLL_ERRORS = 12;
/** Anthropic ends every batch within 24 h; a job still waiting after this has lost its batch. */
export const MAX_BATCH_AGE_MS = 25 * 3_600_000;

export interface AdvanceOptions {
  client: BatchClient;
  /** The cron: may run the goals digest (minutes). The status request never does. */
  digest?: boolean;
  /** Poll even when the last poll is recent (the cron). */
  force?: boolean;
  notesClient?: NotesClient;
  now?: Date;
}

/** One step for one job. Returns what happened (for logs and tests). */
export async function advanceJob(db: SupabaseClient, jobId: string, opts: AdvanceOptions): Promise<string> {
  const job = await loadJob(db, jobId);
  if (!job || job.mode !== "batch") return "skip";
  const now = opts.now ?? new Date();
  if (job.status === "running" || job.status === "canceling") {
    if (!job.batch_id) return "skip";
    if (!opts.force && job.polled_at && now.getTime() - Date.parse(job.polled_at) < POLL_MS) return "recent";
    let batch;
    try {
      batch = await opts.client.messages.batches.retrieve(job.batch_id);
    } catch (err) {
      console.error(`import job: poll: ${(err as Error).message}`.slice(0, 200));
      const errors = ((await loadJob(db, jobId))?.poll_errors ?? 0) + 1;
      await db.from("history_import_jobs").update({ poll_errors: errors, polled_at: now.toISOString() }).eq("id", jobId);
      if (errors >= MAX_POLL_ERRORS || now.getTime() - Date.parse(job.created_at) > MAX_BATCH_AGE_MS) {
        await failLostBatch(db, job, now);
        return "lost";
      }
      return "poll_error";
    }
    await must(db.from("history_import_jobs").update({ counts: countsOf(batch), polled_at: now.toISOString(), poll_errors: 0 }).eq("id", jobId));
    if (batch.processing_status !== "ended") {
      if (now.getTime() - Date.parse(job.created_at) > MAX_BATCH_AGE_MS) {
        await failLostBatch(db, job, now);
        return "lost";
      }
      return "polled";
    }
    const token = await lease(db, jobId, SAVE_LEASE_S);
    if (!token) return "leased";
    try {
      return await saveResults(db, job, opts.client, now, token);
    } finally {
      await release(db, jobId, token);
    }
  }
  if (job.status === "digesting" && opts.digest) {
    const token = await lease(db, jobId, DIGEST_LEASE_S);
    if (!token) return "leased";
    try {
      return await runDigest(db, job, opts.notesClient, now, token);
    } finally {
      await release(db, jobId, token);
    }
  }
  return "skip";
}

/**
 * A batch we can no longer follow (Anthropic keeps failing, or it is older than any batch can
 * be): the job fails, its unread meetings fail with "Försök igen" (the direct path), and its
 * estimate stops counting against the day's room. What was saved and booked stays.
 */
async function failLostBatch(db: SupabaseClient, job: JobRow, now: Date): Promise<void> {
  const at = now.toISOString();
  const { data } = await db
    .from("history_import_jobs")
    .update({ status: "failed", failure: "lost", finished_at: at, ended_at: at })
    .eq("id", job.id)
    .in("status", ["running", "canceling"])
    .select("id");
  if (!data?.length) return;
  await db.from("history_import_items").update({ state: "failed", reason: "error", finished_at: at }).eq("job_id", job.id).in("state", ["waiting", "reading"]);
  console.error("import job: batch lost, job failed");
}

/**
 * Books every finished item's cost on the org's usage ledger exactly once (the item's `booked`
 * flag flips in the same update that reads it), so a run that died midway is booked by the next
 * one and nothing twice. Returns the job's total for the saved items.
 */
export async function bookItemUsage(db: SupabaseClient, job: Pick<JobRow, "id" | "org_id">): Promise<number> {
  const { data, error } = await db
    .from("history_import_items")
    .update({ booked: true })
    .eq("job_id", job.id)
    .eq("booked", false)
    .not("usd", "is", null)
    .select("usd, input_tokens, output_tokens");
  if (error) throw new Error(`import job: book: ${error.message}`);
  const rows = (data ?? []) as { usd: number | string; input_tokens: number | null; output_tokens: number | null }[];
  const u: NotesUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };
  for (const r of rows) {
    u.usd += Number(r.usd);
    u.input += r.input_tokens ?? 0;
    u.output += r.output_tokens ?? 0;
  }
  if (u.usd > 0 || u.input > 0) {
    try {
      await recordClaudeUsage(job.org_id, u);
    } catch (e) {
      console.error(`import job: usage: ${(e as Error).message}`.slice(0, 200));
    }
  }
  const { data: all, error: sumError } = await db.from("history_import_items").select("usd").eq("job_id", job.id).not("usd", "is", null);
  if (sumError) throw new Error(`import job: cost: ${sumError.message}`);
  return ((all ?? []) as { usd: number | string }[]).reduce((n, r) => n + Number(r.usd), 0);
}

async function saveResults(db: SupabaseClient, job: JobRow, client: BatchClient, now: Date, token: string): Promise<string> {
  // A run that died midway left saved items unbooked: book them first.
  await bookItemUsage(db, job);
  const items = new Map((await loadItems(db, job.id)).map((i) => [i.id, i]));
  const people = await orgPeople(db, job.org_id);
  let saved = 0;
  const finish = async (item: ItemRow, patch: Record<string, unknown>, u: NotesUsage | null) => {
    // The transition out of 'reading' is the idempotency point: only one worker gets the row.
    const { data, error } = await db
      .from("history_import_items")
      .update({ ...patch, usd: u?.usd ?? 0, input_tokens: u?.input ?? 0, output_tokens: u?.output ?? 0, finished_at: now.toISOString() })
      .eq("id", item.id)
      .eq("state", "reading")
      .select("id");
    if (error) throw new Error(`import item: ${error.message}`);
    return (data ?? []).length === 1;
  };

  for await (const r of await client.messages.batches.results(job.batch_id!)) {
    const id = itemIdOf(r.custom_id);
    const item = id === null ? undefined : items.get(id);
    if (!item || item.state !== "reading") continue;
    const out = readBatchResult(r.result, people, now);
    if (!out.ok) {
      await finish(item, { state: out.reason === "canceled" ? "skipped" : "failed", reason: out.reason }, out.usage);
      continue;
    }
    const when = protocolDate(out.protocol.date, item.heading_date, item.date_inferred, item.file_date, now);
    if (!when) {
      await finish(item, { state: "failed", reason: "no_date" }, out.usage);
      continue;
    }
    const { data: protocolId, error } = await db.rpc("save_history_protocol_as", {
      p_org_id: job.org_id,
      p_imported_by: job.created_by,
      p_drive_file_id: item.drive_file_id,
      p_section: item.section,
      p_sections: item.sections,
      p_meeting_date: when.date,
      p_date_from: when.dateFrom,
      p_items: out.protocol.items,
      ...(job.audience ? { p_audience: job.audience } : {}),
    });
    if (error) {
      console.error(`import job: save: ${error.message}`.slice(0, 200));
      await finish(item, { state: "failed", reason: "save_failed" }, out.usage);
      continue;
    }
    // The subject (0083): the service role writes the column directly; best effort.
    if (out.protocol.subject) {
      const { error: subjectError } = await db.from("history_protocols").update({ subject: out.protocol.subject }).eq("id", protocolId).eq("org_id", job.org_id);
      if (subjectError) console.error(`import job: subject: ${subjectError.code ?? subjectError.message}`.slice(0, 200));
    }
    if (await finish(item, { state: "done", reason: null, protocol_id: protocolId, meeting_date: when.date, date_from: when.dateFrom }, out.usage)) saved++;
  }
  // A request Anthropic never reported back (should not happen): failed, retryable.
  await db.from("history_import_items").update({ state: "failed", reason: "error", finished_at: now.toISOString() }).eq("job_id", job.id).eq("state", "reading");

  const cost = await bookItemUsage(db, job);
  const { count: done } = await db.from("history_import_items").select("id", { count: "exact", head: true }).eq("job_id", job.id).eq("state", "done");
  // The status as it is now (the admin may have cancelled while results were being saved).
  const current = (await loadJob(db, job.id))?.status ?? job.status;
  // A cancelled batch keeps what was already read, without a digest (the admin stopped it).
  const status: JobStatus = current === "canceling" ? "canceled" : (done ?? 0) > 0 ? "digesting" : "done";
  // Only while this worker holds the lease and the job is still at this step.
  const { data: moved } = await db
    .from("history_import_jobs")
    .update({ status, cost_usd: cost, ended_at: now.toISOString(), ...(status === "digesting" ? {} : { finished_at: now.toISOString() }) })
    .eq("id", job.id)
    .eq("lease_token", token)
    .in("status", ["running", "canceling"])
    .select("id");
  if (!moved?.length) return "superseded";
  // Privacy: the batch's results (cleaned and saved now) are deleted at Anthropic.
  await Promise.resolve(client.messages.batches.delete(job.batch_id!)).catch((e: Error) => console.error(`import job: delete batch: ${e.message}`.slice(0, 200)));
  console.info(`import job: ${saved} protocols saved, $${cost.toFixed(4)} (batch price), → ${status}`);
  return `saved:${saved}`;
}

async function orgPeople(db: SupabaseClient, orgId: string): Promise<string[]> {
  const { data, error } = await db.from("people").select("name").eq("org_id", orgId);
  if (error) throw new Error(`import job: people: ${error.message}`);
  return ((data ?? []) as { name: string }[]).map((p) => p.name);
}

/**
 * The newest meetings that fit the digest (MAX_HISTORY_CHARS): with hundreds of imported
 * protocols the whole history can be too long for one call; the oldest are left out (the digest
 * reads the newest anyway to set every goal's status) and the admin is told how many.
 */
export function fitHistory(history: HistoryMeeting[], max = MAX_HISTORY_CHARS): { history: HistoryMeeting[]; trimmed: number } {
  let size = 2;
  let keep = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    size += JSON.stringify(history[i]).length + 1;
    if (size > max) break;
    keep++;
  }
  return { history: history.slice(history.length - keep), trimmed: history.length - keep };
}

async function runDigest(db: SupabaseClient, job: JobRow, notesClient: NotesClient | undefined, now: Date, token: string): Promise<string> {
  // Only while this worker holds the lease and the job is still digesting.
  const finishWith = (patch: Record<string, unknown>) =>
    must(
      db
        .from("history_import_jobs")
        .update({ status: "done", finished_at: now.toISOString(), ...patch })
        .eq("id", job.id)
        .eq("lease_token", token)
        .eq("status", "digesting"),
    );
  let merged: HistoryMeeting[];
  let names: string[];
  let tier: GoalTier;
  try {
    // For the admin who imported (they open the proposal): the protocols they read, and the
    // goals' tier from them (0082).
    const viewer = await viewerIn(job.org_id, job.created_by);
    if (!viewer?.isAdmin) throw new Error("the importer is no longer an admin");
    const [input, imported] = await Promise.all([loadOverviewInput(db, job.org_id), loadImportedHistory(db, job.org_id, viewer)]);
    names = input.people.map((p) => p.name);
    merged = mergeHistory(imported.meetings, ownHistory(job.org_id, input));
    tier = imported.meetings.length ? imported.tier : "alla";
  } catch (err) {
    console.error(`import job: history: ${(err as Error).message}`.slice(0, 200));
    await finishWith({ proposal_error: "error" });
    return "digest:error";
  }
  const { history, trimmed } = fitHistory(merged);
  if (history.length < 3) {
    await finishWith({ proposal_error: "too_few" });
    return "digest:too_few";
  }
  // At most once: mark the job before the paid call. A run that dies mid-digest (the function's
  // time limit) leaves the mark, and the next run closes the job instead of paying again; the
  // admin can still ask for a proposal by hand.
  const { data: marked, error: markError } = await db
    .from("history_import_jobs")
    .update({ proposal_error: "interrupted" })
    .eq("id", job.id)
    .is("proposal_error", null)
    .select("id");
  if (markError) throw new Error(`import job: mark: ${markError.message}`);
  if (!marked?.length) {
    await finishWith({});
    return "digest:interrupted";
  }
  const res = await digestGoals({ orgId: job.org_id, history, names }, { client: notesClient });
  if (!res.ok) {
    await finishWith({ proposal_error: res.error, cost_usd: Number(job.cost_usd) + (res.usage?.usd ?? 0) });
    return `digest:${res.error}`;
  }
  const { approve, others } = splitForApproval(res.goals);
  const proposal: JobProposal = { goals: approve, explanation: res.explanation, others, meetings: history.length, trimmed, tier };
  await finishWith({ proposal, proposal_error: null, cost_usd: Number(job.cost_usd) + res.usage.usd });
  console.info(`import job: digest over ${history.length} meetings (${trimmed} oldest left out), ${res.goals.length} goals`);
  return "digest:ok";
}

// ---------------------------------------------------------------------------------------------
// Cancelling

/**
 * Batch: asks Anthropic to stop (results already done are still saved). If Anthropic has
 * already ended the batch, nothing is cancelled: its results are saved now and the goals are
 * proposed as usual ("ended"). Direct: stops at once.
 */
export async function cancelJob(db: SupabaseClient, job: JobRow, client: BatchClient): Promise<"canceling" | "canceled" | "ended" | false> {
  const now = new Date().toISOString();
  if (job.mode === "batch" && job.status === "running" && job.batch_id) {
    const current = await client.messages.batches.retrieve(job.batch_id);
    if (current.processing_status === "ended") {
      await advanceJob(db, job.id, { client, force: true });
      return "ended";
    }
    const batch = await client.messages.batches.cancel(job.batch_id);
    await must(db.from("history_import_jobs").update({ status: "canceling", counts: countsOf(batch), polled_at: now }).eq("id", job.id).eq("status", "running"));
    return "canceling";
  }
  if (job.mode === "direct" && job.status === "running") {
    await must(db.from("history_import_items").update({ state: "skipped", reason: "canceled", finished_at: now }).eq("job_id", job.id).eq("state", "waiting"));
    await must(db.from("history_import_jobs").update({ status: "canceled", finished_at: now }).eq("id", job.id).eq("status", "running"));
    return "canceled";
  }
  return false;
}

/** Direct: all items finished → the job is done (the browser then asks for goals as before). */
export async function closeDirectJobIfFinished(db: SupabaseClient, jobId: string): Promise<void> {
  const { count, error } = await db
    .from("history_import_items")
    .select("id", { count: "exact", head: true })
    .eq("job_id", jobId)
    .in("state", ["waiting", "reading"]);
  if (error) throw new Error(`import job: ${error.message}`);
  if (!count) {
    await db.from("history_import_jobs").update({ status: "done", finished_at: new Date().toISOString() }).eq("id", jobId).eq("status", "running");
  }
}

/**
 * A batch job that never got its batch id (the request died between writing the job and
 * Anthropic's answer): after 10 minutes it is failed, so the förening is not "busy" forever and
 * its estimate stops counting against the day's room. Returns how many.
 */
export async function failStaleSubmits(db: SupabaseClient, now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - 10 * 60_000).toISOString();
  const { data, error } = await db
    .from("history_import_jobs")
    .update({ status: "failed", failure: "submit", finished_at: now.toISOString() })
    .eq("mode", "batch")
    .eq("status", "running")
    .is("batch_id", null)
    .lt("created_at", before)
    .select("id");
  if (error) throw new Error(`import jobs: stale: ${error.message}`);
  const ids = ((data ?? []) as { id: string }[]).map((r) => r.id);
  if (ids.length) {
    await db.from("history_import_items").update({ state: "failed", reason: "error", finished_at: now.toISOString() }).in("job_id", ids).in("state", ["waiting", "reading"]);
  }
  return ids.length;
}

/** Every open batch job, oldest first (the cron). */
export async function openBatchJobIds(db: SupabaseClient): Promise<string[]> {
  const { data, error } = await db
    .from("history_import_jobs")
    .select("id")
    .eq("mode", "batch")
    .in("status", ["running", "canceling", "digesting"])
    .order("created_at")
    .limit(50);
  if (error) throw new Error(`import jobs: ${error.message}`);
  return ((data ?? []) as { id: string }[]).map((r) => r.id);
}
