/**
 * The bench: does the notes engine write down only real commitments? Replays meetings through the
 * real engine (scripts/lib/notes-run.ts runReplay, today's path for a new meeting: no Doc, topic
 * led), maps the final notes onto six categories (scripts/lib/bench-score.ts), has a cheap judge
 * match them to gold labels by meaning (scripts/lib/bench-judge.ts) and prints precision/recall
 * per category, owner and date accuracy, the "suggestion → task" count and cost per meeting-hour.
 *
 *   npm run bench -- --source fixtures|ami|private [--only a,b] [--repeat N] [--label base]
 *                    [--budget 2.70] [--ledger <file>] [--tick-sec 45] [--concurrency 2] [--flat]
 *                    [--names export|prod]
 *   npm run bench -- --source ami --check          # $0: gold files, transcripts and speakers valid
 *   npm run bench -- --rescore <run dir> [--offline]   # rescore saved replays (judge from cache; --offline: never call)
 *
 * Sources: fixtures = fixtures/notes/<name>.jsonl with a <name>.gold.json (invented, in the repo);
 * ami = ~/simon-says-data/bench/ami (npm run bench-ami; BENCH_AMI_DIR); private = the user's own
 * meetings in ~/simon-says-private/bench/meetings (npm run bench-private; BENCH_PRIVATE_DIR),
 * never in the repo. --names prod (private only): replay <meeting>.voices.json instead, the lines and
 * speaker names as prod's tick built them, recognised voices included (npm run bench-private -- voices,
 * scripts/lib/bench-voices.ts); default "export": the plain export, as before. A gold marked "draft – unreviewed" is scored but flagged in every table.
 *
 * Output: .notes-replay/bench-<label>-<time>/ (private: ~/simon-says-private/bench/runs/…, since
 * the replays quote the meetings): <meeting>[.r<k>].replay.json, .ticks.jsonl, summary.json and
 * table.txt. With --repeat N each meeting is replayed N times and the ALL rows show mean [min–max]
 * over the N pooled runs, so a change can be compared with error bars.
 *
 * Spend: every engine tick and judge call is added to the ledger (default .notes-replay/bench-spend.json);
 * a run refuses to start once the ledger is at --budget (default 2.70) and stops after the tick that
 * crosses it. Reads ANTHROPIC_API_KEY from the environment or ~/simon-says-private/.env. Never prints it.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { CATEGORIES, checkGold, isDraft, parseGold, type Category, type Gold } from "./lib/bench-gold";
import { cacheKey, JUDGE_EFFORT, JUDGE_MODEL, JUDGE_SYSTEM, JUDGE_VERSION, JudgeOutput, judgeSchema, judgeUser, readCache, toMatches, writeCache } from "./lib/bench-judge";
import { cheapCall } from "./lib/bench-llm";
import { metrics, predictedFrom, PRODUCED, scoreMeeting, spread, sumCounts, type Counts, type Errors, type Pred } from "./lib/bench-score";
import { VOICES_VERSION, type VoicesFile } from "./lib/bench-voices";
import { ledgerAdd, ledgerTotal, loadExpected, loadLines, mmss, runReplay, type Expected, type ReplayResult } from "./lib/notes-run";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

type Source = "fixtures" | "ami" | "private";
/** Whose names the replay reads: the plain export's, or prod's (voices included, .voices.json). */
type Names = "export" | "prod";
const PRIVATE_ROOT = process.env.BENCH_PRIVATE_DIR ?? join(homedir(), "simon-says-private", "bench");
const DIRS: Record<Source, string> = {
  fixtures: join("fixtures", "notes"),
  ami: process.env.BENCH_AMI_DIR ?? join(homedir(), "simon-says-data", "bench", "ami"),
  private: join(PRIVATE_ROOT, "meetings"),
};
const LEDGER = arg("ledger") ?? join(".notes-replay", "bench-spend.json");

interface Meeting {
  name: string;
  source: Source;
  lines: ReturnType<typeof loadLines>;
  expected: Expected;
  gold: Gold;
}

/** The meeting's lines and names as prod built them (.voices.json), over the plain export's. */
function withProdNames(m: Meeting, dir: string): Meeting {
  const path = join(dir, `${m.name}.voices.json`);
  if (!existsSync(path)) throw new Error(`${m.name}: no ${m.name}.voices.json (run npm run bench-private -- voices)`);
  const v = JSON.parse(readFileSync(path, "utf8")) as VoicesFile;
  if (v.version !== VOICES_VERSION || v.kind !== "prod-names") throw new Error(`${m.name}.voices.json: version ${v.version}, want ${VOICES_VERSION}`);
  return {
    ...m,
    lines: v.lines.map(({ speaker, startMs, text }) => ({ speaker, startMs, text })).sort((a, b) => a.startMs - b.startMs),
    expected: { ...m.expected, speakerNames: v.speakerNames },
  };
}

function meetings(source: Source, names: Names = "export"): Meeting[] {
  if (names === "prod" && source !== "private") throw new Error("--names prod: private meetings only");
  const dir = DIRS[source];
  if (!existsSync(dir)) throw new Error(`no ${source} data at ${dir}`);
  const only = arg("only")?.split(",");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".gold.json"))
    .map((f) => basename(f, ".gold.json"))
    .filter((n) => existsSync(join(dir, `${n}.jsonl`)) && (!only || only.includes(n)))
    .sort()
    .map((name) => ({
      name,
      source,
      lines: loadLines(join(dir, `${name}.jsonl`)),
      expected: loadExpected(join(dir, `${name}.expected.json`)),
      gold: parseGold(readFileSync(join(dir, `${name}.gold.json`), "utf8")),
    }))
    .map((m) => (names === "prod" ? withProdNames(m, dir) : m));
}

/** One replay of one meeting, judged and scored. */
interface Run {
  name: string;
  run: number;
  minutes: number;
  engineUsd: number;
  judgeUsd: number;
  draft: boolean;
  preds: Pred[];
  counts: Counts;
  errors: Errors;
}

const judgeCacheDir = (source: Source) => (source === "private" ? join(PRIVATE_ROOT, "judge-cache") : join(".notes-replay", "bench-judge-cache"));

async function judge(m: Pick<Meeting, "gold" | "source">, preds: Pred[], opts: { offline: boolean; budget: number }): Promise<{ out: JudgeOutput; usd: number }> {
  const key = cacheKey(m.gold.items, preds);
  const dir = judgeCacheDir(m.source);
  const cached = readCache(dir, key);
  if (cached) return { out: cached, usd: 0 };
  // Nothing on one side: nothing can match, no call.
  if (!preds.length || !m.gold.items.length) return { out: { pairs: [] }, usd: 0 };
  if (opts.offline) throw new Error(`judge verdict for ${m.gold.meeting} not cached (--offline)`);
  let usd = 0;
  const out = await cheapCall({
    system: JUDGE_SYSTEM,
    user: judgeUser(m.gold.items, preds),
    jsonSchema: judgeSchema(m.gold.items.length, preds.length),
    schema: JudgeOutput,
    effort: JUDGE_EFFORT,
    onUsage: (u) => {
      usd = u.usd;
      const spent = ledgerAdd(u.usd, LEDGER);
      if (spent > opts.budget) console.log(`judge: ledger $${spent.toFixed(4)} past budget $${opts.budget}`);
    },
  });
  writeCache(dir, key, out);
  return { out, usd };
}

function scoreRun(m: Meeting, run: number, r: Pick<ReplayResult, "items" | "ranTicks" | "tickMs" | "totalUsd">, out: JudgeOutput, judgeUsd: number): Run {
  const preds = predictedFrom(r.items, m.gold.me);
  const { counts, errors } = scoreMeeting(m.gold, preds, toMatches(out, m.gold.items, preds));
  return { name: m.name, run, minutes: (r.ranTicks * r.tickMs) / 60_000, engineUsd: r.totalUsd, judgeUsd, draft: isDraft(m.gold), preds, counts, errors };
}

// ---------------------------------------------------------------------------------------------
// Table

const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)}%`);
const sp = (xs: (number | null)[], f: (x: number) => string) => {
  const s = spread(xs);
  if (!s) return "–";
  return s.min === s.max ? f(s.mean) : `${f(s.mean)} [${f(s.min)}–${f(s.max)}]`;
};
const pctF = (x: number) => `${Math.round(x * 100)}%`;
const numF = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

function fmtTable(head: string[], body: string[][]): string {
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => (b[i] ?? "").length)));
  const fmt = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ");
  return [fmt(head), widths.map((w) => "-".repeat(w)).join("  "), ...body.map(fmt)].join("\n");
}

function table(runs: Run[]): string {
  const names = [...new Set(runs.map((r) => r.name))];
  const repeats = Math.max(...runs.map((r) => r.run));
  const head = ["meeting", "min", "n", "gold C/D/S/Q/Dt", "pred T/D", "commit P", "commit R", "dec P", "dec R", "owner", "date", "sugg→task", "unsupp. task", "$ engine", "$/h"];
  const row = (label: string, rs: Run[], perRun: Counts[], minutes: number, draft: boolean) => {
    const ms = perRun.map(metrics);
    const g = perRun[0].byCategory;
    return [
      `${label}${draft ? " (draft)" : ""}`,
      minutes.toFixed(1),
      String(perRun.length),
      `${g.my_commitment.gold + g.other_commitment.gold}/${g.decision.gold}/${g.suggestion.gold}/${g.open_question.gold}/${g.date.gold}`,
      sp(perRun.map((c) => c.commitment.pred), numF) + "/" + sp(perRun.map((c) => c.byCategory.decision.pred), numF),
      sp(ms.map((m) => m.commitmentPrecision), pctF),
      sp(ms.map((m) => m.commitmentRecall), pctF),
      sp(ms.map((m) => m.precision.decision), pctF),
      sp(ms.map((m) => m.recall.decision), pctF),
      sp(ms.map((m) => m.ownerAccuracy), pctF),
      sp(ms.map((m) => m.dateAccuracy), pctF),
      sp(perRun.map((c) => c.suggestionToTask), numF),
      sp(perRun.map((c) => c.unsupportedTask), numF),
      rs.reduce((s, r) => s + r.engineUsd, 0).toFixed(3),
      sp(rs.map((r) => (r.minutes ? r.engineUsd / (r.minutes / 60) : null)), (x) => x.toFixed(2)),
    ];
  };
  const body = names.map((n) => {
    const rs = runs.filter((r) => r.name === n);
    return row(n, rs, rs.map((r) => r.counts), rs[0].minutes, rs[0].draft);
  });
  // ALL: each repeat k pools every meeting's k-th run, so the spread is over whole-bench runs.
  const pooled = Array.from({ length: repeats }, (_, k) => sumCounts(runs.filter((r) => r.run === k + 1).map((r) => r.counts)));
  const minutes = names.reduce((s, n) => s + runs.find((r) => r.name === n)!.minutes, 0);
  const all = row("ALL", runs, pooled, minutes, runs.some((r) => r.draft));
  // $/h over all meeting time per pooled run.
  const perHourOf = (rk: Run[]) => {
    const h = rk.reduce((s, r) => s + r.minutes, 0) / 60;
    return h ? rk.reduce((s, r) => s + r.engineUsd, 0) / h : null;
  };
  all[all.length - 1] = sp(
    Array.from({ length: repeats }, (_, k) => perHourOf(runs.filter((r) => r.run === k + 1))),
    (x) => x.toFixed(2),
  );
  body.push(all);

  // Per category, pooled over meetings.
  const catHead = ["category", "gold", "pred", "precision", "recall"];
  const catBody = CATEGORIES.map((c: Category) => {
    const produced = PRODUCED.includes(c);
    const ms = pooled.map(metrics);
    return [
      c,
      sp(pooled.map((p) => p.byCategory[c].gold), numF),
      produced
        ? sp(pooled.map((p) => p.byCategory[c].pred), numF)
        : "n/a",
      produced
        ? sp(ms.map((m) => m.precision[c]), pctF)
        : "n/a (not produced)",
      produced
        ? sp(ms.map((m) => m.recall[c]), pctF)
        : "n/a (not produced)",
    ];
  });
  const head2 = pooled.map(metrics);
  const lines = [
    fmtTable(head, body),
    "",
    fmtTable(catHead, catBody),
    "",
    `false-task rate (tasks that were a suggestion or nothing): ${sp(head2.map((m) => m.falseTaskRate), pctF)}`,
    `suggestion→decision: ${sp(pooled.map((p) => p.suggestionToDecision), numF)}; open question→task: ${sp(pooled.map((p) => p.questionToTask), numF)}; unsupported decisions: ${sp(pooled.map((p) => p.unsupportedDecision), numF)}; split/duplicate parts: ${sp(pooled.map((p) => p.splits), numF)}; gold claude_can_start: ${pooled[0].claudeCanStart} (engine: n/a, not produced)`,
    `judge $${runs.reduce((s, r) => s + r.judgeUsd, 0).toFixed(4)}`,
    "",
    "gold C/D/S/Q/Dt = commitments/decisions/suggestions/open questions/dates; pred T/D = tasks/decisions the engine wrote.",
    "commit P = tasks matching a gold commitment / tasks; commit R = gold commitments found (owner ignored); owner: right owner among matched commitments with a gold owner;",
    "sugg→task: a task matched to a gold SUGGESTION (the error to remove); unsupp. task: a task matching nothing in the gold.",
    "n > 1: mean [min–max] over runs (ALL: over whole-bench runs). (draft): gold not yet reviewed by a person.",
  ];
  return lines.join("\n");
}

function details(runs: Run[], ms: Map<string, Meeting>): string {
  const out: string[] = [];
  for (const r of runs) {
    const m = ms.get(r.name);
    if (!m) continue;
    const g = new Map(m.gold.items.map((i) => [i.id, i]));
    const p = new Map(r.preds.map((i) => [i.id, i]));
    const lines = [
      ...r.errors.suggestionToTask.map((e) => `SUGG→TASK  ${p.get(e.pred)?.text}  ⇐  ${g.get(e.gold)?.text}`),
      ...r.errors.unsupported.map((id) => `UNSUPPORTED ${p.get(id)?.category} ${p.get(id)?.text}${p.get(id)?.owner ? ` (${p.get(id)?.owner})` : ""}`),
      ...r.errors.wrongOwner.map((e) => `OWNER  ${p.get(e.pred)?.owner ?? "–"} ≠ ${g.get(e.gold)?.owner}: ${g.get(e.gold)?.text}`),
      ...r.errors.wrongDate.map((e) => `DATE  ${p.get(e.pred)?.due ?? "–"} vs ${g.get(e.gold)?.due}: ${g.get(e.gold)?.text}`),
      ...r.errors.missed.map((id) => `${PRODUCED.includes(g.get(id)!.category) ? "MISSED" : "not produced:"} ${g.get(id)?.category} ${g.get(id)?.text}`),
    ];
    if (lines.length) out.push(`\n${r.name} run ${r.run}:`, ...lines.map((l) => `  ${l}`));
  }
  return out.join("\n");
}

/** table.txt and summary.json (numbers only: no item text) in `dir`. */
function saveOutputs(dir: string, runs: Run[], meta: Record<string, unknown>) {
  const repeat = Math.max(...runs.map((r) => r.run));
  writeFileSync(join(dir, "table.txt"), `${table(runs)}\n`);
  const summary = {
    ...meta,
    repeat,
    engineUsd: runs.reduce((s, r) => s + r.engineUsd, 0),
    judgeUsd: runs.reduce((s, r) => s + r.judgeUsd, 0),
    judge: { version: JUDGE_VERSION, model: JUDGE_MODEL, effort: JUDGE_EFFORT },
    runs: runs.map(({ preds: _p, errors: _e, ...rest }) => ({ ...rest, metrics: metrics(rest.counts) })),
    all: Array.from({ length: repeat }, (_, k) => {
      const c = sumCounts(runs.filter((r) => r.run === k + 1).map((r) => r.counts));
      return { run: k + 1, counts: c, metrics: metrics(c) };
    }),
  };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
}

async function pool<T>(tasks: (() => Promise<T>)[], n: number): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, tasks.length) }, async () => {
      while (next < tasks.length) {
        const i = next++;
        out[i] = await tasks[i]();
      }
    }),
  );
  return out;
}

function check(source: Source): number {
  let bad = 0;
  const dir = DIRS[source];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".gold.json"))) {
    const name = basename(f, ".gold.json");
    const problems: string[] = [];
    let gold: Gold | null = null;
    try {
      gold = JSON.parse(readFileSync(join(dir, f), "utf8")) as Gold;
      problems.push(...checkGold(gold));
      if (gold.meeting !== name) problems.push(`meeting ${gold.meeting} ≠ file ${name}`);
    } catch (e) {
      problems.push((e as Error).message);
    }
    if (!existsSync(join(dir, `${name}.jsonl`))) problems.push("no transcript");
    else {
      const lines = loadLines(join(dir, `${name}.jsonl`));
      const names = loadExpected(join(dir, `${name}.expected.json`)).speakerNames ?? {};
      const unknown = [...new Set(lines.map((l) => l.speaker))].filter((s) => !names[s]);
      if (unknown.length) problems.push(`speakers without a name: ${unknown.join(", ")}`);
      if (!lines.length) problems.push("empty transcript");
      else
        console.log(
          `${problems.length ? "FAIL" : "ok  "} ${name}: ${lines.length} lines, ${mmss(lines.at(-1)!.startMs + 5000)}, ${gold?.items.length ?? 0} gold items, ${gold?.status ?? "?"}`,
        );
    }
    for (const p of problems) console.log(`     ${p}`);
    bad += problems.length;
  }
  return bad;
}

async function main() {
  const budget = Number(arg("budget") ?? 2.7);
  const offline = flag("offline");

  const rescore = arg("rescore");
  if (rescore) {
    const saved = readdirSync(rescore).filter((f) => f.endsWith(".replay.json"));
    const byName = new Map<string, Meeting>();
    const runs: Run[] = [];
    for (const f of saved.sort()) {
      const s = JSON.parse(readFileSync(join(rescore, f), "utf8")) as ReplayResult & { name: string; run: number; source: Source };
      const m = byName.get(s.name) ?? meetings(s.source).find((x) => x.name === s.name);
      if (!m) continue;
      byName.set(s.name, m);
      const preds = predictedFrom(s.items, m.gold.me);
      const { out, usd } = await judge(m, preds, { offline, budget });
      runs.push(scoreRun(m, s.run, s, out, usd));
    }
    console.log(table(runs) + details(runs, byName));
    saveOutputs(rescore, runs, { rescored: new Date().toISOString(), source: runs.length ? byName.get(runs[0].name)?.source : null });
    console.log(`\nsaved: ${join(rescore, "table.txt")}, summary.json`);
    return;
  }

  const source = (arg("source") ?? "fixtures") as Source;
  if (!(source in DIRS)) throw new Error(`--source must be fixtures, ami or private`);
  if (flag("check")) process.exit(check(source) ? 1 : 0);

  const tickMs = Number(arg("tick-sec") ?? 45) * 1000;
  const label = arg("label") ?? "run";
  const repeat = Math.max(1, Number(arg("repeat") ?? 1));
  const mode = flag("flat") ? "flat" : "topics";
  const names = (arg("names") ?? "export") as Names;
  if (names !== "export" && names !== "prod") throw new Error("--names must be export or prod");
  const ms = meetings(source, names);
  if (!ms.length) throw new Error(`no ${source} meetings with a gold file`);
  const spentBefore = ledgerTotal(LEDGER);
  if (spentBefore >= budget) throw new Error(`spend ledger $${spentBefore.toFixed(4)} ≥ budget $${budget}: not starting`);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = source === "private" ? join(PRIVATE_ROOT, "runs", `bench-${label}-${stamp}`) : join(".notes-replay", `bench-${label}-${stamp}`);
  mkdirSync(outDir, { recursive: true });
  console.log(`bench "${label}" (${source}, ${mode}, names ${names}, tick ${tickMs / 1000}s): ${ms.length} meetings × ${repeat}, ledger ${LEDGER} $${spentBefore.toFixed(4)} of $${budget} → ${outDir}`);
  const drafts = ms.filter((m) => isDraft(m.gold)).map((m) => m.name);
  if (drafts.length) console.log(`note: draft – unreviewed gold for ${drafts.join(", ")}`);

  let stopped: string | null = null;
  const jobs = ms.flatMap((m) => Array.from({ length: repeat }, (_, k) => ({ m, k: k + 1 })));
  const done = await pool(
    jobs.map(({ m, k }) => async (): Promise<Run | null> => {
      if (stopped) return null;
      const tag = repeat > 1 ? `${m.name}.r${k}` : m.name;
      let r: ReplayResult;
      try {
        r = await runReplay({
          lines: m.lines,
          expected: m.expected,
          tickMs,
          docless: true,
          ...(mode === "topics" ? { topics: true as const } : {}),
          maxFailedTicks: 2,
          onTick: (t) => {
            appendFileSync(join(outDir, `${tag}.ticks.jsonl`), `${JSON.stringify(t)}\n`);
            const spent = ledgerAdd(t.usage.usd, LEDGER);
            console.log(`[${tag}] tick ${t.tick}${t.final ? " FINAL" : ""} ops=${t.ops.length} $${t.usage.usd.toFixed(4)} stop=${t.stop}  ledger $${spent.toFixed(4)}`);
            if (spent > budget) throw new Error(`budget $${budget} exceeded (ledger $${spent.toFixed(4)})`);
          },
        });
      } catch (e) {
        stopped = (e as Error).message;
        console.log(`[${tag}] stopped: ${stopped}`);
        return null;
      }
      writeFileSync(join(outDir, `${tag}.replay.json`), JSON.stringify({ name: m.name, run: k, source, mode, names, ...r }, null, 2));
      const preds = predictedFrom(r.items, m.gold.me);
      const { out, usd } = await judge(m, preds, { offline: false, budget });
      return scoreRun(m, k, r, out, usd);
    }),
    Number(arg("concurrency") ?? 2),
  );
  const runs = done.filter((x): x is Run => x !== null);
  if (!runs.length) throw new Error(`no run finished${stopped ? `: ${stopped}` : ""}`);
  const t = table(runs);
  const d = details(runs, new Map(ms.map((m) => [m.name, m])));
  console.log(`\n${t}\n${d}`);
  const engineUsd = runs.reduce((s, r) => s + r.engineUsd, 0);
  const judgeUsd = runs.reduce((s, r) => s + r.judgeUsd, 0);
  saveOutputs(outDir, runs, { label, source, mode, names, ...(names === "prod" ? { namesVersion: VOICES_VERSION } : {}), tickSec: tickMs / 1000, stopped });
  console.log(`\nthis run: engine $${engineUsd.toFixed(4)} + judge $${judgeUsd.toFixed(4)}; ledger total $${ledgerTotal(LEDGER).toFixed(4)} of $${budget}`);
  if (stopped) console.log(`STOPPED EARLY: ${stopped} (only finished meetings are in the table)`);
  console.log(`saved: ${outDir}`);
}

main().catch((err) => {
  const e = err as { status?: number; message?: string };
  console.error("bench failed:", e.status ?? "", e.message ?? err);
  process.exit(1);
});
