// Shared by scripts/notes-replay.ts (one transcript, verbose) and scripts/notes-eval.ts (every
// fixture, a table): replay a transcript tick by tick through the real notes engine, then score the
// notes against the fixture's expected file. Scoring (notes-score.ts) is pure, so saved runs can be
// rescored for $0.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { addToIndex, normalizeRef, type SourceIndex } from "@/lib/notes/sources";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { formatLine } from "@/lib/docs/format-render";
import { formatItem } from "@/lib/docs/notes";
import { FORMAT_NAMES, STANDARD } from "@/lib/formats/standard";
import type { AgendaContext } from "@/lib/notes/agenda-prompt";
import { churn, churnStrict, updateNotes, type NotesClient, type NotesUsage } from "@/lib/notes/engine";
import type { NotesItem, NotesOp, NotesSection } from "@/lib/notes/schema";
import { groupByTopic, type Topic } from "@/lib/notes/topics";
import { attendeesItem, topicLine } from "@/lib/docs/topic-render";
import { ENKEL } from "@/lib/formats/standard";
import { ownerLabel, resolveOwner } from "@/lib/people/roles";
import { rolePeople, type Expected, type TickItems } from "./notes-score";

export * from "./notes-score";

export interface Line {
  speaker: string;
  startMs: number;
  text: string;
}

export interface TickLog {
  tick: number;
  final: boolean;
  ops: NotesOp[];
  usage: NotesUsage;
  thinking: number | null;
  hit: number;
  churn: number | null;
  churnStrict: number | null;
  ms: number;
  stop: string | null;
  dropped: number;
  servedBy: string | null;
  /** 0069: the times Claude cited ("src") this tick, and how many named a line it was sent. */
  cites?: { refs: number; valid: number };
  items: NotesItem[];
  /** Claude's answer text as returned (before validation), so dropped ops can be read afterwards. */
  raw?: string;
  /** Topic mode: the talking points after this tick. */
  topics?: Topic[];
  /** Agenda mode: no notes call this tick: "idle" (no new lines). */
  skipped?: "idle";
}

export interface ReplayResult {
  lineCount: number;
  endMs: number;
  tickMs: number;
  tickCount: number;
  ranTicks: number;
  meetingHours: number;
  totalUsd: number;
  perHour: number;
  churns: number[];
  strictChurns: number[];
  medianChurn: number;
  medianStrictChurn: number;
  items: NotesItem[];
  log: TickLog[];
  /** Topic mode: the talking points at the end (key → heading). */
  topics?: Topic[];
}

export function apiKey(): string {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const path = process.env.SIMON_SAYS_ENV ?? join(homedir(), "simon-says-private", ".env");
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*ANTHROPIC_API_KEY\s*=\s*(.*?)\s*$/);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, "$2");
  }
  throw new Error(`ANTHROPIC_API_KEY not set and not in ${path}`);
}

export const mmss = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

export const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function loadLines(file: string): Line[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Line)
    .sort((a, b) => a.startMs - b.startMs);
}

export function loadExpected(path: string): Expected {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Expected) : {};
}

/** One transcript block per tick of `tickMs` meeting time, as Task 10 builds them. */
export function buildBlocks(lines: Line[], tickMs: number): { blocks: string[]; endMs: number } {
  const { chunks, endMs } = chunkLines(lines, tickMs);
  return { blocks: chunks.map(blockText), endMs };
}

/** The lines of each tick of `tickMs` meeting time. */
export function chunkLines(lines: Line[], tickMs: number): { chunks: Line[][]; endMs: number } {
  const endMs = lines.at(-1)!.startMs + 5000;
  const chunks: Line[][] = [];
  for (let t = 0; t < Math.ceil(endMs / tickMs); t++) {
    chunks.push(lines.filter((l) => l.startMs >= t * tickMs && l.startMs < (t + 1) * tickMs));
  }
  return { chunks, endMs };
}

const blockText = (chunk: Line[]) => chunk.map((l) => `[${mmss(l.startMs)}] ${l.speaker}: ${l.text}`).join("\n");

/** The fixture's agenda as the plain lines of the agenda Doc (labels and their sub lines). */
export function agendaDocLines(expected: Expected): string[] {
  return (expected.agenda?.items ?? []).flatMap((a) => [a.label, ...(a.sub ?? [])]);
}

/** The fixture's standard format (Veckomöte unless the expected file names another). */
const profileOf = (expected: Expected) => STANDARD[expected.agenda?.profile ?? "veckomote"];

/**
 * Docless (PR D): the engine's text inputs as the tick builds them from the stored rows: no tab
 * text; our own lines are each row's last_rendered_text (formatItem, as renderedRows stores it
 * without a Doc), plus the topic labels in topic mode (topicOwnLines).
 */
export function doclessInput(items: NotesItem[], topics: Topic[] | undefined, _human: unknown[] = []): { text: string; ownLines: string[] } {
  const own = items.map((i) => formatItem(i));
  return { text: "", ownLines: [...own, ...(topics ?? []).filter((t) => !t.gone && t.label).map((t) => t.label)] };
}

/** Docless: the fixture's human lines as a person's locked lines (an app edit), never Claude's to change. */
export function lockedHuman(human: { section?: NotesSection; line: string }[]): NotesItem[] {
  return human.map((h, i) => ({ id: `h${i + 1}`, section: h.section ?? "note", text: h.line }));
}

/** The notes tab in agenda mode: the agenda Doc's lines, then our items as the format renderer writes them, then human lines. */
export function agendaTabText(
  expected: Expected,
  items: NotesItem[],
  humanLines: { section: NotesSection; line: string }[] = [],
): { text: string; ownLines: string[] } {
  const people = rolePeople(expected);
  const label = (owner: string) => ownerLabel(resolveOwner(owner, people), owner, "role");
  const own = items.map((i) => formatLine(i, { profile: profileOf(expected), ownerLabel: label }));
  return { text: [...agendaDocLines(expected), ...own, ...humanLines.map((h) => h.line)].join("\n"), ownLines: own };
}

/** What the notes engine is told about the agenda (the tick's agendaContext, from the fixture). */
export function agendaContextOf(expected: Expected): AgendaContext {
  const profile = profileOf(expected);
  return {
    formatName: FORMAT_NAMES[profile.kind],
    decisionPrefix: profile.decisionPrefix,
    groupBy: "role",
    numbering: profile.numbering,
    anchors: (expected.agenda?.items ?? []).map((a) => ({ key: a.key, label: a.label, role: a.role, humanText: (a.sub ?? []).join("\n") })),
    people: (expected.people ?? []).map((p) => ({ name: p.name, role: p.role })),
  };
}

/** Last meeting's open tasks, pre-filled under the followup item as c1… (never Claude's to write). */
export function carriedItems(expected: Expected): NotesItem[] {
  const anchor = expected.agenda?.items.find((a) => a.role === "followup")?.key;
  return (expected.carried ?? []).map((c) => ({
    id: c.id,
    section: "action" as const,
    text: c.text,
    owner: c.owner,
    carried: true,
    ...(anchor ? { anchor } : {}),
  }));
}

const HEADINGS: [NotesSection, string][] = [
  ["attendees", "Närvarande"],
  ["decision", "Beslut"],
  ["action", "Att göra"],
  ["note", "Diskuterat"],
  ["now", "Pågår nu"],
];

/**
 * Topic mode: the notes tab as a topic Doc has it (lib/docs/topic-render.ts): the header line, the
 * Närvarande line, each topic's heading and lines, then "Att göra" with every task; and the lines
 * that are ours (`ownLines`, as the tick sends them). Human lines go at the end.
 */
export function topicTabText(items: NotesItem[], topics: Topic[], humanLines: { line: string }[] = []): { text: string; ownLines: string[] } {
  const ctx = { profile: ENKEL, ownerLabel: (o: string) => o };
  const own: string[] = [];
  const out = ["LIVE · uppdaterad –"];
  const attendees = attendeesItem(items);
  if (attendees) own.push(topicLine(attendees, ctx));
  const { groups, tasks } = groupByTopic(topics, items);
  for (const g of groups) {
    own.push(g.topic.label, ...[...g.facts, ...g.decisions, ...g.tasks].map((i) => topicLine(i, ctx)));
  }
  const copies = tasks.map((i) => topicLine({ ...i, anchor: "tasks" }, ctx));
  own.push(...copies);
  out.push(...own.slice(0, attendees ? 1 : 0), ...own.slice(attendees ? 1 : 0, own.length - copies.length), "Att göra", ...copies, ...humanLines.map((h) => h.line));
  return { text: out.join("\n"), ownLines: own };
}

/** The notes tab as Task 9 renders it (header + headings + one line per item), plus human-typed lines. */
export function tabText(items: NotesItem[], humanLines: { section: NotesSection; line: string }[] = []): string {
  const out = ["● LIVE · uppdaterad –"];
  for (const [section, title] of HEADINGS) {
    out.push(title);
    for (const item of items.filter((i) => i.section === section)) out.push(formatItem(item));
    for (const h of humanLines.filter((h) => h.section === section)) out.push(h.line);
  }
  return out.join("\n");
}

export function opLine(op: NotesOp): string {
  if (op.op === "remove") return `- remove ${op.id}`;
  if (op.op === "add") return `+ ${op.item.id} [${op.item.section}] ${formatItem(op.item)}`;
  const parts = (["text", "owner", "due", "doneWhen"] as const).filter((k) => op[k] !== undefined).map((k) => `${k}=${JSON.stringify(op[k])}`);
  return `~ ${op.id} ${parts.join(" ")}`;
}

/** The real SDK client, wrapped so the caller sees each raw message (thinking tokens, serving model). */
/** 0069: the cited times in Claude's raw answer, and how many resolve to a line it was sent. */
function countCites(msg: BetaMessage | undefined, index: SourceIndex): { refs: number; valid: number } {
  const text = (msg?.content ?? []).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  let refs = 0;
  let valid = 0;
  try {
    for (const op of (JSON.parse(text) as { ops?: { src?: unknown }[] }).ops ?? []) {
      for (const r of Array.isArray(op.src) ? op.src : []) {
        refs++;
        const t = typeof r === "string" ? normalizeRef(r) : null;
        if (t && index.has(t)) valid++;
      }
    }
  } catch {
    // malformed output: counted by the engine
  }
  return { refs, valid };
}

export function makeClient(onMessage: (m: BetaMessage) => void): NotesClient {
  const sdk = new Anthropic({ apiKey: apiKey(), timeout: 120_000, maxRetries: 2 });
  return {
    beta: {
      messages: {
        stream: (body) => {
          const s = sdk.beta.messages.stream(body);
          return {
            finalMessage: async () => {
              const m = (await s.finalMessage()) as BetaMessage;
              onMessage(m);
              return m;
            },
          };
        },
      },
    },
  };
}

/**
 * Replay `lines` through the engine: one call per tick (transcript so far), then a final pass when
 * every tick ran. `onTick` sees each tick as it finishes (printing, spend ledger; throw to abort).
 *
 * `agenda: true` (a fixture with an agenda in its expected file) replays what lib/meetings/tick.ts
 * does in the format layout: the tab holds the agenda Doc's lines plus our items as the format
 * renderer writes them (`ownLines`) and last meeting's tasks are pre-filled as c1…. A tick with
 * no new lines makes no call.
 */
export async function runReplay(opts: {
  lines: Line[];
  expected: Expected;
  tickMs: number;
  maxTicks?: number;
  realtime?: boolean;
  speed?: number;
  agenda?: true;
  /** Topic mode (`expected.topics`): the engine gets topics (a Standard topic Doc), as the tick sends them. */
  topics?: true;
  /**
   * PR D: replay a meeting WITHOUT a Google Doc, exactly as lib/meetings/tick.ts's docless branch
   * sends it (the in-app document path): no notes-tab text, no human text under agenda items, our
   * own lines as the stored rows' last_rendered_text (formatItem; topic labels too in topic mode),
   * and a person's lines (the fixture's human_lines) as locked items, as an app edit reaches the
   * engine. Agenda, topics and carried tasks as before.
   */
  docless?: true;
  /** Tests: a fake client in place of the SDK. */
  client?: NotesClient;
  onTick?: (t: TickLog) => void;
  /**
   * Stop the replay after this many ticks without a usable answer (max_tokens, refusal, malformed):
   * a runaway prompt must not keep spending. Default: never.
   */
  maxFailedTicks?: number;
}): Promise<ReplayResult> {
  const { lines, expected, tickMs } = opts;
  const docless = opts.docless === true;
  const fullAgenda = opts.agenda && expected.agenda ? agendaContextOf(expected) : null;
  // Docless: the outline's items only (nobody types under an item outside the app).
  const agenda = fullAgenda && docless ? { ...fullAgenda, anchors: fullAgenda.anchors.map((a) => ({ ...a, humanText: "" })) } : fullAgenda;
  const { chunks, endMs } = chunkLines(lines, tickMs);
  const blocksAll = chunks.map(blockText);
  const tickCount = chunks.length;
  // Holder (not a plain `let`): TypeScript does not see the callback assign it.
  const seen: { last?: BetaMessage } = {};
  // Every answer is seen (also a test's fake client), so the log keeps its raw text.
  const base = opts.client ?? makeClient(() => undefined);
  const client: NotesClient = {
    beta: {
      messages: {
        stream: (body) => {
          const call = base.beta.messages.stream(body);
          return { finalMessage: async () => (seen.last = await call.finalMessage()) };
        },
      },
    },
  };

  let items: NotesItem[] = agenda ? carriedItems(expected) : [];
  // Topic mode: the talking points so far (the tick reads them back from the Doc's headings).
  let topics: Topic[] | undefined = opts.topics && !agenda ? [] : undefined;
  let nextId: string | undefined;
  // Agenda mode: how many ticks the notes engine has read.
  let sentTick = 0;
  const log: TickLog[] = [];
  const churns: number[] = [];
  const strictChurns: number[] = [];
  let totalUsd = 0;
  const ranTicks = Math.min(tickCount, opts.maxTicks ?? Infinity);
  const plan = [
    ...Array.from({ length: ranTicks }, (_, i) => ({ n: i + 1, final: false })),
    ...(ranTicks === tickCount ? [{ n: tickCount + 1, final: true }] : []),
  ];
  const zero: NotesUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, usd: 0 };
  const names = expected.speakerNames ?? {};
  let sourceIndex: SourceIndex = new Map();
  let failedTicks = 0;
  for (const step of plan) {
    if (failedTicks >= (opts.maxFailedTicks ?? Infinity)) break;
    if (opts.realtime && step.n > 1 && !step.final) await new Promise((r) => setTimeout(r, tickMs / (opts.speed ?? 1)));
    const upTo = Math.min(step.n, tickCount);
    const atMs = upTo * tickMs;
    const human = (expected.human_lines ?? []).filter((h) => h.atMs < atMs);
    const prev = items;
    const t0 = Date.now();
    seen.last = undefined;

    const unsent = chunks.slice(sentTick, upTo).flat();
    const noLines = step.final ? lines.length === 0 : unsent.length === 0;
    const skipped: TickLog["skipped"] = agenda && noLines ? "idle" : undefined;
    let out: Awaited<ReturnType<typeof updateNotes>> | null = null;
    if (!skipped) {
      const blocks = blocksAll.slice(0, upTo);
      const tab = docless
        ? doclessInput(items, topics, human)
        : agenda
          ? agendaTabText(expected, items, human)
          : topics
            ? topicTabText(items, topics, human)
            : null;
      // 0069: the lines sent, as the tick indexes them.
      const sent = chunks.slice(0, upTo);
      sourceIndex = sent.reduce<SourceIndex>(
        (index, c) => addToIndex(index, c.filter((l) => lines.includes(l)).map((l) => ({ key: `eval:${lines.indexOf(l)}:0`, startMs: l.startMs }))),
        new Map(),
      );
      out = await updateNotes(
        {
          orgName: expected.orgName ?? "Föreningen",
          transcriptBlocks: blocks,
          speakerNames: names,
          notesTabText: docless ? "" : tab ? tab.text : tabText(items, human),
          items,
          locked: docless ? lockedHuman(human) : [],
          deletedIds: [],
          final: step.final,
          nextId,
          sources: sourceIndex,
          ...(agenda && tab ? { agenda, ownLines: tab.ownLines } : {}),
          // Flat (v1) docless: no ownLines, as the tick sends a Privat recording.
          ...(topics && tab ? { topics, ownLines: tab.ownLines } : {}),
        },
        { client },
      );
      if (agenda && out.stopReason !== "error") sentTick = upTo;
      items = out.items;
      if (topics && out.topics) topics = out.topics;
      nextId = out.nextId;
    }
    const msg = seen.last as BetaMessage | undefined;
    const cites = out ? countCites(msg, sourceIndex) : undefined;
    const u = out?.usage ?? zero;
    const prompt = u.input + u.cacheRead + u.cacheWrite;
    const c = out && prev.length ? churn(prev, items, []) : null;
    const cs = out && prev.some((i) => i.section !== "now") ? churnStrict(prev, items, []) : null;
    if (!step.final && c !== null) churns.push(c);
    if (!step.final && cs !== null) strictChurns.push(cs);
    totalUsd += u.usd;
    const t: TickLog = {
      tick: step.n,
      final: step.final,
      ops: out?.ops ?? [],
      usage: u,
      thinking: msg?.usage.output_tokens_details?.thinking_tokens ?? null,
      hit: prompt ? u.cacheRead / prompt : 0,
      churn: c,
      churnStrict: cs,
      ms: Date.now() - t0,
      stop: out ? out.stopReason : (skipped ?? null),
      dropped: out?.dropped ?? 0,
      servedBy: msg?.model ?? null,
      ...(cites ? { cites } : {}),
      items,
      ...(msg ? { raw: msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") } : {}),
      ...(topics ? { topics } : {}),
      ...(skipped ? { skipped } : {}),
    };
    log.push(t);
    opts.onTick?.(t);
    if (out?.failure && out.failure !== "all_dropped") failedTicks++;
  }

  const meetingHours = (ranTicks * tickMs) / 3_600_000;
  return {
    lineCount: lines.length,
    endMs,
    tickMs,
    tickCount,
    ranTicks,
    meetingHours,
    totalUsd,
    perHour: totalUsd / meetingHours,
    churns,
    strictChurns,
    medianChurn: median(churns),
    medianStrictChurn: median(strictChurns),
    items,
    log,
    ...(topics ? { topics } : {}),
  };
}

/** Each tick's items with the meeting time its transcript reaches (the final pass: the end). */
export function ticksOf(r: Pick<ReplayResult, "log" | "tickMs" | "tickCount" | "endMs">): TickItems[] {
  return r.log.map((t) => ({ items: t.items, atMs: t.final ? r.endMs : Math.min(t.tick, r.tickCount) * r.tickMs }));
}

// ---------------------------------------------------------------------------------------------
// Spend ledger (across runs): .notes-replay/spend.json by default (notes-eval --ledger <file>)

export const DEFAULT_LEDGER = join(".notes-replay", "spend.json");

export function ledgerTotal(file: string = DEFAULT_LEDGER): number {
  if (!existsSync(file)) return 0;
  return (JSON.parse(readFileSync(file, "utf8")) as { totalUsd: number }).totalUsd;
}

export function ledgerAdd(usd: number, file: string = DEFAULT_LEDGER): number {
  mkdirSync(dirname(file), { recursive: true });
  const total = ledgerTotal(file) + usd;
  writeFileSync(file, JSON.stringify({ totalUsd: total, updated: new Date().toISOString() }, null, 2));
  return total;
}
