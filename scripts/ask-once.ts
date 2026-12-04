/**
 * Fråga (0101) once against the real Claude API, on fictional snippets (no database, no spend
 * ledger): the prompt, the cheap model and the citation filter exactly as the app runs them.
 *
 *   npm run ask-once [-- --q "Vad bestämde vi om budgeten?"]
 *
 * Prints the answer, its sources, tokens and cost (about $0.001). Reads ANTHROPIC_API_KEY from
 * the environment or ~/simon-says-private/.env. Never prints it.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { NotesClient, NotesUsage } from "@/lib/notes/engine";
import { askMeetings } from "@/lib/search/ask";
import { MARK_END as E, MARK_START as S, toResults } from "@/lib/search/query";
import { apiKey } from "./lib/notes-run";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// Fictional: Paddelklubben Exempel.
const RESULTS = toResults([
  {
    kind: "meeting",
    id: "00000000-0000-4000-8000-000000000001",
    org_id: "00000000-0000-4000-8000-0000000000aa",
    org_name: "Paddelklubben Exempel",
    org_kind: "forening",
    title: "Styrelsemöte november",
    started_at: "2026-11-26T18:00:00+00:00",
    score: 1,
    hits: [
      { source: "decision", text: `${S}Budgeten${E} för 2027 blir 48 000 kr, varav 12 000 kr till nya kanoter`, item_id: "d1", at_ms: 1_512_000, rank: 0.6 },
      { source: "task", text: "Karin tar fram offert på två kanoter till nästa möte", item_id: "t2", at_ms: 1_640_000, rank: 0.3 },
      { source: "transcript", text: `Jag tycker vi ska vänta med ${S}budgeten${E} för bryggan till våren`, at_ms: 1_480_000, who: "Jonas Holm", rank: 0.25 },
    ],
  },
  {
    kind: "meeting",
    id: "00000000-0000-4000-8000-000000000002",
    org_id: "00000000-0000-4000-8000-0000000000aa",
    org_name: "Paddelklubben Exempel",
    org_kind: "forening",
    title: "Styrelsemöte oktober",
    started_at: "2026-10-22T18:00:00+00:00",
    score: 0.6,
    hits: [{ source: "decision", text: `Förslag till ${S}budget${E} tas upp i november`, item_id: "d4", at_ms: 900_000, rank: 0.4 }],
  },
]);

async function main() {
  const question = arg("q") ?? "Vad bestämde vi om budgeten?";
  const client = new Anthropic({ apiKey: apiKey(), timeout: 30_000, maxRetries: 0 }) as unknown as NotesClient;
  let usage: NotesUsage | null = null;
  const t0 = Date.now();
  const r = await askMeetings(question, {
    search: async () => RESULTS,
    takeQuota: async () => true,
    ledgerOrg: async () => "",
    client,
    offline: true,
    onUsage: (u) => void (usage = u),
  });
  console.log(`Q: ${question}\n`);
  if (r.state === "answer") {
    for (const s of r.sentences) console.log(`${s.text} [${s.sources.join(", ")}]`);
    console.log("\nSources:");
    for (const s of r.sources) console.log(`  ${s.n}. ${s.title} · ${s.space} · ${s.startedAt.slice(0, 10)}${s.time ? ` · ${s.time}` : ""} → ${s.href}\n     ${s.text}`);
  } else console.log(`(${r.state})`);
  const u = usage as NotesUsage | null;
  console.log(`\n${Date.now() - t0} ms${u ? ` · ${u.input} in / ${u.output} out · $${u.usd.toFixed(5)}` : ""}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
