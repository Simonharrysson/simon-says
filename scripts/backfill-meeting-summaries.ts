/**
 * One-off, NOT run by the meeting-cards PR: give older meetings (before the AI summary, 0085) the
 * same stored summary new meetings get, so their Möten cards and meeting pages can show it.
 * Paid (one Claude call per meeting), so it is a DRY RUN unless `--apply` is passed: the dry run
 * prints how many meetings qualify and an estimated cost, and calls nothing.
 *
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx tsx --conditions=react-server scripts/backfill-meeting-summaries.ts [--org <id>] [--limit <n>] [--max-usd 0.25]
 *   … --apply   (also needs the app's env: ANTHROPIC_API_KEY etc.; asks nothing, so approve the dry run's cost first)
 *
 * Guards: only Simon Says' own Supabase project (PROJECT_REF in SUPABASE_URL), and a spend cap:
 * `--max-usd` (default $0.25) stops BEFORE a call whose estimate would cross it (the dry run says
 * how many fit). Re-running picks up where it stopped: done meetings have a stored summary.
 *
 * Which meetings: exactly the ones richSummary (lib/summaries/rich.ts) would summarise today, i.e. a
 * finished meeting of a förening or Företag that is not a Testmöte or a Privat möte, has a
 * transcript, has no stored summary, and was never attempted (summary_attempts 0). --apply goes
 * through richSummary itself, so the one-call-per-meeting lease, the daily spend cap and the
 * kill switch all apply, and it is safe to re-run. Never prints meeting content or the key.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { MODEL_PRICES, NOTES_MODEL } from "@/lib/notes/engine";
import { TRANSCRIPT_MAX_CHARS } from "@/lib/privat/summary";
import { MEETING_SUMMARY_SYSTEM_PROMPT } from "@/lib/summaries/ai";

const PAGE = 1000;
/** Simon Says' Supabase project: any other URL is refused (no backfill against the wrong database). */
const PROJECT_REF = "orvdeynkpfcujocrjgud";
const DEFAULT_MAX_USD = 0.25;
const CHARS_PER_TOKEN = 3;
/** Instructions + people + notes around the transcript, in tokens (rounded up). */
const FIXED_INPUT_TOKENS = Math.ceil(MEETING_SUMMARY_SYSTEM_PROMPT.length / CHARS_PER_TOKEN) + 1500;
/** A summary answer (title, gist, topics, decisions, tasks), in tokens (rounded up). */
const OUTPUT_TOKENS = 1500;

interface MeetingRow {
  id: string;
  org_id: string;
  started_at: string;
  started_by: string | null;
  ended_at: string | null;
  private: boolean | null;
  is_test: boolean | null;
  agenda_roles: Record<string, string> | null;
  summary_attempts: number | null;
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function candidates(db: SupabaseClient, orgId?: string): Promise<(MeetingRow & { orgName: string })[]> {
  const orgs = new Map<string, { name: string; kind: string }>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from("orgs").select("id, name, kind").range(from, from + PAGE - 1);
    if (error) throw new Error(`orgs: ${error.message}`);
    for (const o of (data ?? []) as { id: string; name: string; kind: string }[]) orgs.set(o.id, o);
    if ((data ?? []).length < PAGE) break;
  }
  const out: (MeetingRow & { orgName: string })[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = db
      .from("meetings")
      .select("id, org_id, started_at, started_by, ended_at, private, is_test, agenda_roles, summary_attempts")
      .eq("status", "done")
      .order("started_at")
      .range(from, from + PAGE - 1);
    if (orgId) q = q.eq("org_id", orgId);
    const { data, error } = await q;
    if (error) throw new Error(`meetings: ${error.message}`);
    const rows = (data ?? []) as MeetingRow[];
    for (const m of rows) {
      const org = orgs.get(m.org_id);
      if (!org || org.kind === "privat" || m.is_test || m.private || (m.summary_attempts ?? 0) >= 1) continue;
      out.push({ ...m, orgName: org.name });
    }
    if (rows.length < PAGE) break;
  }
  if (!out.length) return out;
  // No stored summary yet.
  const stored = new Set<string>();
  for (let i = 0; i < out.length; i += 100) {
    const { data, error } = await db.from("meeting_ai_summaries").select("meeting_id").in("meeting_id", out.slice(i, i + 100).map((m) => m.id));
    if (error) throw new Error(`summaries: ${error.message}`);
    for (const r of (data ?? []) as { meeting_id: string }[]) stored.add(r.meeting_id);
  }
  return out.filter((m) => !stored.has(m.id));
}

/** Characters of transcript sent to Claude (sent segments only, capped as the prompt caps them); 0: none. */
async function transcriptChars(db: SupabaseClient, meetingId: string): Promise<number> {
  let chars = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from("segments").select("text").eq("meeting_id", meetingId).not("tick_no", "is", null).range(from, from + PAGE - 1);
    if (error) throw new Error(`segments: ${error.message}`);
    for (const s of (data ?? []) as { text: string | null }[]) chars += (s.text?.length ?? 0) + 24; // "[hh:mm:ss] speaker: "
    if ((data ?? []).length < PAGE) break;
  }
  return Math.min(chars, TRANSCRIPT_MAX_CHARS);
}

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  if (!url.includes(PROJECT_REF)) throw new Error(`SUPABASE_URL is not Simon Says' project (${PROJECT_REF}): refusing.`);
  const maxUsd = Number(arg("--max-usd") ?? DEFAULT_MAX_USD);
  if (!Number.isFinite(maxUsd) || maxUsd < 0) throw new Error("--max-usd must be a number ≥ 0.");
  const apply = process.argv.includes("--apply");
  const limit = Number(arg("--limit") ?? Infinity);
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const price = MODEL_PRICES[NOTES_MODEL];

  const all = await candidates(db, arg("--org"));
  const withTranscript: { m: (typeof all)[number]; chars: number }[] = [];
  for (const m of all) {
    const chars = await transcriptChars(db, m.id);
    if (chars > 0) withTranscript.push({ m, chars });
  }
  const estimate = (chars: number) => ((FIXED_INPUT_TOKENS + chars / CHARS_PER_TOKEN) * price.input + OUTPUT_TOKENS * price.output) / 1e6;
  const picked = withTranscript.slice(0, Number.isFinite(limit) ? limit : undefined);
  const usd = picked.reduce((sum, { chars }) => sum + estimate(chars), 0);
  // The cap: the meetings, in order, while the running estimate stays within --max-usd.
  let capped = 0;
  const within: typeof picked = [];
  for (const p of picked) {
    if (capped + estimate(p.chars) > maxUsd) break;
    capped += estimate(p.chars);
    within.push(p);
  }
  console.log(`finished meetings without a summary: ${all.length}; with a transcript (would be summarised): ${withTranscript.length}; picked: ${picked.length}`);
  console.log(`estimated cost for all picked: $${usd.toFixed(2)} (${NOTES_MODEL}, about $${picked.length ? (usd / picked.length).toFixed(3) : "0"} per meeting; rounded up)`);
  console.log(`within --max-usd $${maxUsd.toFixed(2)}: ${within.length} meetings, about $${capped.toFixed(2)}`);
  if (!apply) {
    console.log("dry run: nothing called. Re-run with --apply after approving the cost.");
    return;
  }

  // Only now: the app's modules that call Claude (they read the full app env).
  const { richSummary } = await import("@/lib/summaries/rich");
  let ok = 0;
  let none = 0;
  for (const { m } of within) {
    const { data: items, error } = await db.from("note_items").select("*").eq("meeting_id", m.id).order("position");
    if (error) throw new Error(`items: ${error.message}`);
    const rows = (items ?? []) as { section: string; text: string; deleted_by_human?: boolean | null }[];
    const presentNames = rows.filter((r) => r.section === "attendees" && !r.deleted_by_human).map((r) => r.text);
    const res = await richSummary(
      { meeting: { ...m, agenda_roles: (m.agenda_roles ?? null) as never }, orgName: m.orgName, items: rows as never, presentNames },
      { now: () => new Date() },
      () => 10 * 60_000,
    );
    if (res.status === "ready") ok++;
    else none++;
    console.log(`${m.id}: ${res.status}${res.status === "none" ? ` (${res.reason})` : ""}`);
  }
  console.log(`done: ${ok} summarised, ${none} not${within.length < picked.length ? `; stopped before the $${maxUsd.toFixed(2)} cap (${picked.length - within.length} left; re-run to continue)` : ""}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
