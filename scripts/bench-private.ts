/**
 * The bench's private source: the user's own meetings, kept OUT of the repo (default
 * ~/simon-says-private/bench, BENCH_PRIVATE_DIR). Four steps:
 *
 *   npm run bench-private -- export --me "<recorder's name>" [--from 2026-11-30] [--to 2026-12-05] [--url <supabase url>]
 *       Read-only: done meetings started in [from, to) with their segments and speaker names →
 *       meetings/<date>-<id8>.jsonl + .expected.json (labels S<n>-speaker_k as the tick builds them).
 *   npm run bench-private -- voices [--url <supabase url>]
 *       Read-only, $0: for every exported meeting, the lines and speaker-name map as prod's notes tick
 *       built them, recognised voices (Röster: voice_turns) included → meetings/<name>.voices.json
 *       (scripts/lib/bench-voices.ts), and how many gold commitments' lines now carry "me"'s name.
 *       Replayed with `npm run bench -- --names prod`; without it the plain export is replayed.
 *   npm run bench-private -- draft [--only a,b] [--budget 2.70] [--ledger <file>]
 *       A cheap model drafts gold labels for every meeting without a gold → <name>.gold.json, status
 *       "draft – unreviewed".
 *   npm run bench-private -- sheet
 *       review.html: tick or fix each label (≈10 minutes), then export bench-review.json.
 *   npm run bench-private -- import <bench-review.json>
 *       Applies the review; a meeting marked Klar becomes status "reviewed".
 *
 * Supabase: SUPABASE_SECRET_KEY (service role) from the environment or ~/simon-says-private/.env;
 * select only. The URL from --url or SUPABASE_URL. Never prints a key. Meeting content stays in
 * the private directory; this script and its prompt hold none.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { applyReview, parseGold, type Gold, type ReviewExport } from "./lib/bench-gold";
import { DRAFT_SCHEMA, DRAFT_SYSTEM, DraftOutput, draftGold, draftUser } from "./lib/bench-draft";
import { cheapCall } from "./lib/bench-llm";
import { reviewSheet } from "./lib/bench-sheet";
import { goldCoverage, prodNames, type Coverage, type VoicesFile } from "./lib/bench-voices";
import { loadMeetingVoices } from "@/lib/voice/read";
import type { SegmentRead, SessionRead, SpeakerRead } from "@/lib/meetings/tick";
import { ledgerAdd, ledgerTotal, loadExpected, loadLines, type Line } from "./lib/notes-run";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const ROOT = process.env.BENCH_PRIVATE_DIR ?? join(homedir(), "simon-says-private", "bench");
const DIR = join(ROOT, "meetings");
const LEDGER = arg("ledger") ?? join(ROOT, "spend.json");

function envValue(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  const path = process.env.SIMON_SAYS_ENV ?? join(homedir(), "simon-says-private", ".env");
  if (!existsSync(path)) return undefined;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`));
    if (m) return m[1].replace(/^(['"])(.*)\1$/, "$2");
  }
  return undefined;
}

interface SegmentRow {
  el_session_id: string;
  segment_index: number;
  run_index: number;
  speaker: string;
  text: string;
  start_ms: number;
  tick_no: number | null;
}

function serviceClient() {
  const url = arg("url") ?? envValue("SUPABASE_URL");
  const key = envValue("SUPABASE_SECRET_KEY");
  if (!url || !key) throw new Error("need --url (or SUPABASE_URL) and SUPABASE_SECRET_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function exportMeetings() {
  const me = arg("me");
  if (!me) throw new Error('--me "<recorder name>" is required (whose tasks are "mine")');
  const db = serviceClient();
  const from = arg("from") ?? "2026-11-30";
  const to = arg("to") ?? "2026-12-05";
  const { data: meetings, error } = await db
    .from("meetings")
    .select("id, title, started_at, ended_at, org_id")
    .eq("status", "done")
    .gte("started_at", from)
    .lt("started_at", to)
    .order("started_at");
  if (error) throw new Error(`meetings: ${error.message}`);
  mkdirSync(DIR, { recursive: true });
  const index: Record<string, unknown>[] = [];
  for (const m of meetings ?? []) {
    const name = `${(m.started_at as string).slice(0, 10)}-${(m.id as string).slice(0, 8)}`;
    const [{ data: sessions, error: e1 }, { data: speakers, error: e2 }, { data: org }] = await Promise.all([
      db.from("el_sessions").select("id, started_at").eq("meeting_id", m.id),
      db.from("speaker_map").select("el_session_id, speaker_label, display_name, merged_into_label").eq("meeting_id", m.id),
      db.from("orgs").select("name").eq("id", m.org_id).maybeSingle(),
    ]);
    if (e1 || e2) throw new Error(`sessions/speakers: ${(e1 ?? e2)!.message}`);
    // PostgREST caps a response at 1000 rows: page.
    const segs: SegmentRow[] = [];
    for (let off = 0; ; off += 1000) {
      const { data, error: e3 } = await db
        .from("segments")
        .select("el_session_id, segment_index, run_index, speaker, text, start_ms, tick_no")
        .eq("meeting_id", m.id)
        .order("start_ms")
        .order("segment_index")
        .order("run_index")
        .range(off, off + 999);
      if (e3) throw new Error(`segments: ${e3.message}`);
      segs.push(...((data ?? []) as SegmentRow[]));
      if (!data || data.length < 1000) break;
    }
    // As lib/meetings/tick.ts: session numbers in start order, S<n>-<label>, merged labels followed.
    const numbers = new Map(
      [...(sessions ?? [])].sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)) || String(a.id).localeCompare(String(b.id))).map((s, i) => [s.id as string, i + 1]),
    );
    const mapRow = (sid: string, label: string) => (speakers ?? []).find((s) => s.el_session_id === sid && s.speaker_label === label);
    const resolve = (sid: string, label: string) => {
      let l = label;
      for (let i = 0; i < 5; i++) {
        const next = mapRow(sid, l)?.merged_into_label as string | null | undefined;
        if (!next) break;
        l = next;
      }
      return l;
    };
    const speakerNames: Record<string, string> = {};
    const lines: Line[] = [];
    for (const s of segs.sort((a, b) => (a.tick_no ?? 1e9) - (b.tick_no ?? 1e9) || a.start_ms - b.start_ms || (numbers.get(a.el_session_id) ?? 0) - (numbers.get(b.el_session_id) ?? 0) || a.segment_index - b.segment_index || a.run_index - b.run_index)) {
      const raw = resolve(s.el_session_id, s.speaker);
      const label = `S${numbers.get(s.el_session_id) ?? 0}-${raw}`;
      speakerNames[label] ??= (mapRow(s.el_session_id, raw)?.display_name as string | undefined) ?? label;
      lines.push({ speaker: label, startMs: Number(s.start_ms), text: s.text.replace(/\s*\n\s*/g, " ").trim() });
    }
    if (!lines.length) continue;
    writeFileSync(join(DIR, `${name}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    writeFileSync(
      join(DIR, `${name}.expected.json`),
      JSON.stringify({ source: `Private meeting ${m.id} (never in the repo)`, orgName: org?.name ?? "Föreningen", speakerNames, title: m.title, me }, null, 2) + "\n",
    );
    const minutes = (lines.at(-1)!.startMs + 5000) / 60_000;
    index.push({ name, id: m.id, title: m.title, startedAt: m.started_at, minutes: Math.round(minutes * 10) / 10, lines: lines.length });
    console.log(`${name}: ${lines.length} lines, ${minutes.toFixed(1)} min, ${Object.keys(speakerNames).length} speakers`);
  }
  writeFileSync(join(ROOT, "meetings.json"), JSON.stringify(index, null, 2) + "\n");
  console.log(`→ ${DIR} (${index.length} meetings)`);
}

/**
 * Select only. As lib/meetings/tick.ts loadContext reads a meeting: its segments with a tick_no
 * (and end_ms, wall_start_at for the voices), sessions, speaker_map, and the recognised voices
 * through lib/voice/read.ts itself. Not read: a call's sides (no exported meeting has one) and the
 * addressed-name suggestions (never a name in the map). Prints counts only.
 */
async function voices() {
  const db = serviceClient();
  const index = JSON.parse(readFileSync(join(ROOT, "meetings.json"), "utf8")) as { name: string; id: string }[];
  const only = arg("only")?.split(",");
  const total: Record<string, Coverage> = {};
  for (const { name, id } of index.filter((m) => !only || only.includes(m.name))) {
    const { data: meeting, error } = await db.from("meetings").select("id, started_at, capture_source, checkin_window").eq("id", id).single();
    if (error || !meeting) throw new Error(`meeting ${name}: ${error?.message ?? "missing"}`);
    if (meeting.checkin_window) console.log(`${name}: has a legacy Må-runda window; its lines are kept here (the tick hides them)`);
    const segments: SegmentRead[] = [];
    for (let off = 0; ; off += 1000) {
      const { data, error: e } = await db
        .from("segments")
        .select("el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, tick_no, transcript_written_at, wall_start_at")
        .eq("meeting_id", id)
        .not("tick_no", "is", null)
        .order("tick_no")
        .order("el_session_id")
        .order("segment_index")
        .order("run_index")
        .range(off, off + 999);
      if (e) throw new Error(`segments ${name}: ${e.message}`);
      segments.push(...((data ?? []) as SegmentRead[]).map((r) => ({ ...r, start_ms: Number(r.start_ms), end_ms: Number(r.end_ms ?? r.start_ms) })));
      if (!data || data.length < 1000) break;
    }
    const [{ data: sessions, error: e1 }, { data: speakers, error: e2 }] = await Promise.all([
      db.from("el_sessions").select("id, started_at").eq("meeting_id", id),
      db
        .from("speaker_map")
        .select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split, voice_off")
        .eq("meeting_id", id),
    ]);
    if (e1 || e2) throw new Error(`sessions/speakers ${name}: ${(e1 ?? e2)!.message}`);
    const heard = await loadMeetingVoices(id, meeting.started_at as string, segments, db);
    const file: VoicesFile = prodNames(segments, (sessions ?? []) as SessionRead[], (speakers ?? []) as SpeakerRead[], heard);
    writeFileSync(join(DIR, `${name}.voices.json`), JSON.stringify(file) + "\n");
    const own = file.lines.filter((l) => l.voice === "own").length;
    const goldPath = join(DIR, `${name}.gold.json`);
    let cov = "";
    if (existsSync(goldPath)) {
      const c = goldCoverage(parseGold(readFileSync(goldPath, "utf8")), file.lines);
      for (const [k, v] of Object.entries(c)) {
        const t = (total[k] ??= { found: 0, total: 0, named: 0, certain: 0, ownVoice: 0, namedOther: 0 });
        for (const f of Object.keys(v) as (keyof Coverage)[]) t[f] += v[f];
      }
      cov = `; gold mine ${c.my_commitment.named}/${c.my_commitment.total} named me (${c.my_commitment.certain} certain), others' ${c.other_commitment.named}/${c.other_commitment.total} named me`;
    }
    console.log(`${name}: ${file.lines.length} lines, ${heard.lines.size} with a voice, ${own} named by their own voice, ${Object.keys(file.speakerNames).length} map entries${cov}`);
  }
  for (const [k, v] of Object.entries(total)) {
    console.log(`ALL ${k}: ${v.total} gold, ${v.found} lines found, ${v.named} carry me's name (${v.certain} certain, ${v.ownVoice} by own voice), ${v.namedOther} carry someone else's`);
  }
}

const names = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => basename(f, ".jsonl"))
    .sort();

async function draft() {
  const budget = Number(arg("budget") ?? 2.7);
  const only = arg("only")?.split(",");
  for (const name of names().filter((n) => !only || only.includes(n))) {
    if (existsSync(join(DIR, `${name}.gold.json`))) {
      console.log(`${name}: has a gold, skipped`);
      continue;
    }
    if (ledgerTotal(LEDGER) >= budget) throw new Error(`ledger at budget $${budget}`);
    const expected = loadExpected(join(DIR, `${name}.expected.json`)) as ReturnType<typeof loadExpected> & { me?: string };
    const me = expected.me;
    if (!me) throw new Error(`${name}: expected file has no "me"`);
    const lines = loadLines(join(DIR, `${name}.jsonl`));
    let usd = 0;
    const out = await cheapCall({
      system: DRAFT_SYSTEM,
      user: draftUser(lines, expected.speakerNames ?? {}, me),
      jsonSchema: DRAFT_SCHEMA as unknown as Record<string, unknown>,
      schema: DraftOutput,
      maxTokens: 12000,
      onUsage: (u) => {
        usd = u.usd;
        ledgerAdd(u.usd, LEDGER);
      },
    });
    const gold = draftGold(name, me, out);
    writeFileSync(join(DIR, `${name}.gold.json`), JSON.stringify(gold, null, 2) + "\n");
    console.log(`${name}: ${gold.items.length} draft labels, $${usd.toFixed(4)} (ledger $${ledgerTotal(LEDGER).toFixed(4)})`);
  }
}

function sheet() {
  const meta = existsSync(join(ROOT, "meetings.json")) ? (JSON.parse(readFileSync(join(ROOT, "meetings.json"), "utf8")) as { name: string; title?: string; minutes?: number }[]) : [];
  const golds = names()
    .filter((n) => existsSync(join(DIR, `${n}.gold.json`)))
    .map((n) => {
      const g = parseGold(readFileSync(join(DIR, `${n}.gold.json`), "utf8"));
      const m = meta.find((x) => x.name === n);
      return { ...g, title: m?.title ? `${m.title} (${n})` : n, minutes: m?.minutes };
    })
    // Shortest first: the ones the baseline can afford come first.
    .sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
  const file = join(ROOT, "review.html");
  writeFileSync(file, reviewSheet(golds));
  console.log(`${golds.length} meetings, ${golds.reduce((s, g) => s + g.items.length, 0)} labels → ${file}`);
}

function importReview(file: string) {
  const reviews = JSON.parse(readFileSync(file, "utf8")) as ReviewExport[];
  for (const r of reviews) {
    const path = join(DIR, `${r.meeting}.gold.json`);
    if (!existsSync(path)) {
      console.log(`${r.meeting}: no draft, skipped`);
      continue;
    }
    const gold: Gold = applyReview(parseGold(readFileSync(path, "utf8")), r);
    writeFileSync(path, JSON.stringify(gold, null, 2) + "\n");
    console.log(`${r.meeting}: ${gold.items.length} labels, ${gold.status}`);
  }
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "export") return exportMeetings();
  if (cmd === "voices") return voices();
  if (cmd === "draft") return draft();
  if (cmd === "sheet") return sheet();
  if (cmd === "import") return importReview(process.argv[3]);
  throw new Error("usage: bench-private export|voices|draft|sheet|import <file>");
}

main().catch((err) => {
  console.error("bench-private failed:", (err as Error).message ?? err);
  process.exit(1);
});
