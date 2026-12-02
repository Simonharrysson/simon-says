/**
 * Briefs eval (0083). FICTIONAL notes (scripts/lib/briefs-fixtures.ts: one advisory firm, three
 * counterparts, one closed internal topic, pinned "today") → the real extraction (one call per
 * meeting) → the real briefs call → an LLM grader (scripts/lib/briefs-grade.ts) + code checks.
 *
 *   npm run eval:briefs -- --paid --budget 1         # paid; every answer cached by request hash
 *   npm run eval:briefs -- --cache-only               # regrade cached answers, refuses any paid call
 *
 * Prints THE number since 0086: unsupported claims (every description, brief sentence and dated
 * line the grader can't find in the notes, plus any inference word and trap; target 0, the run
 * exits 1 otherwise), then line precision, recall of the known facts, whether each card line is
 * right, usefulness, the subject extraction, and the spend. Spend goes to .notes-replay/spend-briefs.json; a call is refused when the ledger plus
 * its estimate would pass --budget (USD, default 1). Reads ANTHROPIC_API_KEY from the environment
 * or ~/simon-says-private/.env; never prints it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { messageUsage, NOTES_MODEL, PRICES, type NotesClient } from "@/lib/notes/engine";
import { extractProtocol } from "@/lib/history/extract";
import { buildBriefs } from "@/lib/history/briefs";
import { briefHistory } from "@/lib/history/briefs-input";
import type { HistoryMeeting } from "@/lib/history/types";
import { MEETINGS, ORG_KIND, ORG_NAME, OWN_MEETINGS, SUBJECTS, TODAY, VIEWER, type SubjectKey } from "./lib/briefs-fixtures";
import { gradeWithModel, linesOf, score } from "./lib/briefs-grade";
import { apiKey, ledgerAdd, ledgerTotal } from "./lib/notes-run";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const LEDGER = arg("ledger") ?? join(".notes-replay", "spend-briefs.json");
const CACHE = join(".notes-replay", "briefs-cache");
const OUT = join(".notes-replay", "briefs-eval");
const estimateUsd = (body: unknown, outTokens: number) => (JSON.stringify(body).length / 3) * (PRICES.input / 1e6) + outTokens * (PRICES.output / 1e6);

let spentThisRun = 0;

function client(budget: number): NotesClient {
  const sdk = flag("cache-only") ? null : new Anthropic({ apiKey: apiKey(), timeout: 300_000, maxRetries: 1 });
  mkdirSync(CACHE, { recursive: true });
  return {
    beta: {
      messages: {
        stream: (body) => ({
          finalMessage: async () => {
            const key = createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 24);
            const file = join(CACHE, `${key}.json`);
            if (!flag("fresh") && existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as BetaMessage;
            if (!sdk) throw new Error(`cache-only: no cached answer for ${key}`);
            const worst = estimateUsd(body, 6_000);
            const spent = ledgerTotal(LEDGER);
            if (spent + worst > budget) throw new Error(`budget: ledger $${spent.toFixed(4)} + estimate $${worst.toFixed(4)} > $${budget}`);
            const m = (await sdk.beta.messages.stream(body).finalMessage()) as BetaMessage;
            const usd = messageUsage(m.usage, m.model ?? NOTES_MODEL).usd;
            spentThisRun += usd;
            const total = ledgerAdd(usd, LEDGER);
            console.log(`  paid $${usd.toFixed(4)} (${m.usage.input_tokens} in, ${m.usage.output_tokens} out, stop ${m.stop_reason}) ledger $${total.toFixed(4)}`);
            writeFileSync(file, JSON.stringify(m));
            return m;
          },
        }),
      },
    },
  };
}

async function main() {
  if (!flag("paid") && !flag("cache-only")) {
    console.log("Pass --paid (with --budget) or --cache-only. The $0 checks run in vitest (scripts/lib/briefs-eval.test.ts).");
    return;
  }
  const budget = Number(arg("budget") ?? 1);
  const c = client(budget);

  console.log("== extraction");
  const history: HistoryMeeting[] = [];
  let subjectsRight = 0;
  for (const m of MEETINGS) {
    const res = await extractProtocol({ orgId: null, title: m.title, text: m.text, people: [] }, { client: c, checkSpend: false });
    if (!res.ok) {
      console.log(`  ${m.id}: FAILED ${res.error}`);
      continue;
    }
    const got = res.protocol.subject;
    const right = m.subject ? Boolean(got && SUBJECTS[m.subject as SubjectKey].match.test(got)) : true;
    if (right) subjectsRight++;
    const names = res.protocol.items.some((i) => /Maja|Johan|Sara/.test(`${i.text} ${i.owner ?? ""}`));
    console.log(`  ${m.id}: ${res.protocol.date} subject=${JSON.stringify(got)} ${right ? "ok" : "WRONG"} · ${res.protocol.items.length} items · names kept: ${names}`);
    history.push({ id: m.id, date: res.protocol.date ?? "2026-01-01", source: "import", subject: got, items: res.protocol.items });
  }

  console.log("\n== briefs");
  const res = await buildBriefs(
    { orgId: null, history: briefHistory(history, OWN_MEETINGS), context: { today: TODAY, viewer: VIEWER, orgName: ORG_NAME, orgKind: ORG_KIND } },
    { client: c, checkSpend: false },
  );
  if (!res.ok) throw new Error(`briefs failed: ${res.error}`);
  for (const b of res.briefs) {
    console.log(`\n${b.subject}${b.description ? ` · ${b.description}` : ""}${b.website ? ` · ${b.website}` : ""}  meetings: ${b.meetings.join(",")}`);
    console.log(`  ${b.brief}`);
    if (b.next) console.log(`  Kort: ${b.next.source.date}: ${b.next.text}  ▶ ${b.next.source.id}${b.next.item ? " (item)" : ""}`);
    for (const w of b.watch) console.log(`  · ${w.source.date}: ${w.text}  ▶ ${w.source.id}`);
  }

  console.log("\n== grading");
  const ss = res.briefs.find((b) => b.meetings.includes("ss1"));
  console.log(`\nSimon Says meeting without a subject (ss1) landed on: ${ss?.subject ?? "NONE"}`);
  const notes = [...MEETINGS.map((m) => ({ id: m.id, title: m.title, text: m.text })), ...OWN_MEETINGS.map((m) => ({ id: m.id, title: `Simon Says-möte ${m.date}: ${m.title}`, text: m.items.map((i) => `${i.kind === "decision" ? "Beslut" : "Uppgift"}: ${i.owner ? `(${i.owner}) ` : ""}${i.text}`).join("\n") }))];
  const g = await gradeWithModel(res.briefs, c, notes);
  if ("error" in g) throw new Error(`grader failed: ${g.error}`);
  const s = score(res.briefs, g.answer);
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  console.log(`UNSUPPORTED CLAIMS: ${s.unsupported} of ${s.claims}${s.unsupported ? `\n  ${s.unsupportedClaims.join("\n  ")}` : ""}`);
  console.log(`lines: ${s.correctLines}/${s.lines} correct → precision ${pct(s.precision)}`);
  console.log(`recall of required known lines: ${s.requiredFound.length}/${s.requiredFound.length + s.requiredMissed.length} → ${pct(s.recall)}${s.requiredMissed.length ? ` (missed: ${s.requiredMissed.join(", ")})` : ""}`);
  console.log(`card line right: ${JSON.stringify(s.nextCorrect)}`);
  console.log(`useful (relationship + status + right card line): ${pct(s.useful)}`);
  console.log(`subjects extracted right: ${subjectsRight}/${MEETINGS.length}`);
  if (s.problems.length) console.log(`problems:\n  ${s.problems.join("\n  ")}`);
  console.log(`\nspend this run: $${spentThisRun.toFixed(4)} · ledger: $${ledgerTotal(LEDGER).toFixed(4)}`);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "last.json"), JSON.stringify({ briefs: res.briefs, lines: linesOf(res.briefs), grader: g.answer, score: s }, null, 2));
  if (s.unsupported > 0 || ss === undefined || !SUBJECTS.tallbo.match.test(ss.subject)) process.exitCode = 1;
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
