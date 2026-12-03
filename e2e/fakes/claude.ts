import type { IncomingMessage, ServerResponse } from "node:http";
import { GOALS_SYSTEM_PROMPT } from "@/lib/dashboard/goals";
import { ROLES_SYSTEM_PROMPT } from "@/lib/agenda/roles";
import { BRIEF_PICK_SYSTEM_PROMPT } from "@/lib/brief/pick";
import { LEARN_SYSTEM_PROMPT } from "@/lib/formats/learn-prompt";
import { STADGAR_SYSTEM_PROMPT } from "@/lib/formats/stadgar";
import { BRIEF_SYSTEM_PROMPT } from "@/lib/history/briefs-input";
import { DIGEST_SYSTEM_PROMPT } from "@/lib/history/digest";
import { EXTRACT_SYSTEM_PROMPT } from "@/lib/history/extract-prompt";
import { NAMES_SYSTEM_PROMPT } from "@/lib/names/extract";
import { AGENDA_SYSTEM_PROMPT } from "@/lib/notes/agenda-prompt";
import { SYSTEM_PROMPT, TOPICS_SYSTEM_PROMPT } from "@/lib/notes/prompt";
import { PRIVAT_SUMMARY_SYSTEM_PROMPT } from "@/lib/privat/summary";
import { MEETING_SUMMARY_SYSTEM_PROMPT } from "@/lib/summaries/ai";
import { BOARD_SYSTEM_PROMPT } from "@/lib/website/board";
import { MEMORY_SYSTEM_PROMPT } from "@/lib/memory/prompt";
import { TIPS_SYSTEM_PROMPT } from "@/lib/live/tips";
import { FAKE_BOARD } from "./website";
import { readBody, send } from "./google";
import { SCRIPTED } from "./scripted";

export { SCRIPTED };

// The fake Claude behind the e2e app (ANTHROPIC_BASE_URL): POST /v1/messages, streamed (SSE) like
// the SDK's `beta.messages.stream()` expects. Calls are told apart by their system prompt, as
// test/meeting-sim.ts `scriptedClient` does, and answered with fixed, schema-valid JSON. An
// unknown prompt is a 500 and lands in `problems`: a call nobody scripted never passes quietly.

export type ClaudeKind = "privat-summary" | "meeting-summary" | "notes" | "agenda-notes" | "names" | "stadgar" | "stadgar-both" | "goals" | "extract" | "digest" | "roles" | "brief" | "website-board" | "memory" | "history-briefs" | "tips" | "format-learn";

const KINDS: [string, ClaudeKind][] = [
  [PRIVAT_SUMMARY_SYSTEM_PROMPT, "privat-summary"],
  [MEETING_SUMMARY_SYSTEM_PROMPT, "meeting-summary"],
  [AGENDA_SYSTEM_PROMPT, "agenda-notes"],
  [SYSTEM_PROMPT, "notes"],
  // Standard's topic Doc: the same scripted notes, each under the scripted topic (v1 ignores "topic").
  [TOPICS_SYSTEM_PROMPT, "notes"],
  [NAMES_SYSTEM_PROMPT, "names"],
  [STADGAR_SYSTEM_PROMPT, "stadgar"],
  [GOALS_SYSTEM_PROMPT, "goals"],
  [EXTRACT_SYSTEM_PROMPT, "extract"],
  [DIGEST_SYSTEM_PROMPT, "digest"],
  [ROLES_SYSTEM_PROMPT, "roles"],
  [BRIEF_PICK_SYSTEM_PROMPT, "brief"],
  [BOARD_SYSTEM_PROMPT, "website-board"],
  [MEMORY_SYSTEM_PROMPT, "memory"],
  [BRIEF_SYSTEM_PROMPT, "history-briefs"],
  [TIPS_SYSTEM_PROMPT, "tips"],
  [LEARN_SYSTEM_PROMPT, "format-learn"],
];

export interface ClaudeCall {
  at: string;
  kind: ClaudeKind | "unknown";
  /** The user message's text, cut. */
  text: string;
}

type Body = {
  system?: string | { text?: string }[];
  messages?: { content: string | { type: string; text?: string }[] }[];
  stream?: boolean;
};

const systemText = (b: Body) => (typeof b.system === "string" ? b.system : (b.system ?? []).map((s) => s.text ?? "").join(""));
const userText = (b: Body) =>
  (b.messages ?? [])
    .map((m) => (typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join("\n")))
    .join("\n");

/** The scripted task's Vem, När and Klart när. */
const complete = { owner: SCRIPTED.actionOwner, due: SCRIPTED.actionDue, done_when: SCRIPTED.actionDoneWhen };
/** The final notes pass asks for the meeting's title (0048): the scripted one goes with its ops. */
const withTitle = (text: string, out: { ops: unknown[] }) => (text.includes('Also set "title"') ? { ...out, title: SCRIPTED.title } : out);

function answer(kind: ClaudeKind, text: string): unknown {
  switch (kind) {
    case "notes":
      // Once per meeting: later ticks see the items in the notes state and add nothing.
      if (text.includes(SCRIPTED.decision)) return withTitle(text, { ops: [] });
      return withTitle(text, {
        ops: [
          { op: "add", id: "a", section: "decision", topic: SCRIPTED.topic, text: SCRIPTED.decision },
          { op: "add", id: "b", section: "action", topic: SCRIPTED.topic, text: SCRIPTED.action, ...complete },
          { op: "add", id: "c", section: "now", text: SCRIPTED.now },
          ...(text.includes(SCRIPTED.tasksOrg)
            ? SCRIPTED.incomplete.map((t, i) => ({ op: "add", id: `t${i}`, section: "action", topic: SCRIPTED.topic, text: t, owner: "Erik Lund" }))
            : []),
        ],
      });
    case "agenda-notes":
      if (text.includes(SCRIPTED.decision)) return withTitle(text, { ops: [] });
      return withTitle(text, {
        ops: [
          { op: "add", id: "a", kind: "decision", anchor: "notes", text: SCRIPTED.decision },
          { op: "add", id: "b", kind: "task", anchor: "notes", text: SCRIPTED.action, ...complete },
          ...(text.includes(SCRIPTED.tasksOrg)
            ? SCRIPTED.incomplete.map((t, i) => ({ op: "add", id: `t${i}`, kind: "task", anchor: "notes", text: t, owner: "Erik Lund" }))
            : []),
        ],
      });
    case "names": {
      // By voice: speaker_k is SCRIPTED.names[k]. The fake ElevenLabs merges speaker_3 into speaker_1
      // (one person heard as two voices): speaker_3 gets no name of its own (two labels with one
      // name are rightly asked about, and a second name would conflict with the merge).
      const labels = [...new Set(text.match(/S\d+-speaker_\d+/g) ?? [])];
      // Only names of the förening's known people are "heard": a förening without them keeps its
      // voices unnamed (attendance unsure).
      const known = text.split("<transcript>")[0];
      const nameOf = (label: string) => {
        const name = label.endsWith("speaker_3") ? undefined : SCRIPTED.names[Number(label.split("_").at(-1))];
        return name && known.includes(name) ? name : undefined;
      };
      return { speakers: labels.filter((l) => nameOf(l)).map((speaker) => ({ speaker, name: nameOf(speaker), needs_confirm: false })) };
    }
    case "privat-summary": {
      // The open tasks come in as "[t1] text …": the first is done, the rest still open. A first
      // recording (no open tasks) gets the first task, later ones a new task.
      const keys = [...text.matchAll(/^\[(t\d+)\] /gm)].map((m) => m[1]);
      const p = SCRIPTED.privat;
      return {
        summary: p.summary,
        decisions: keys.length ? [] : [p.decision],
        facts: [],
        // The user took it on ("jag"; the e2e user has no name): their own task (context_tasks.mine).
        tasks: [{ text: keys.length ? p.nextTask : p.firstTask, owner: "jag", due: null }],
        questions: [p.question],
        people: [],
        topics: ["labb 2"],
        previous: keys.map((id, i) => ({ id, status: i === 0 ? "done" : "open" })),
      };
    }
    case "meeting-summary":
      // A förening's structured summary (0086): built from the scripted decision and task.
      // Its own strings: the meeting page shows it above the notes' decisions and tasks, so the
      // scripted decision, task and title must not appear twice there.
      return {
        title: "Styrelsemöte – planering",
        gist: "Mötet gick igenom planeringen.",
        topics: [{ name: "Planering", minutes: 1, bullets: ["Planeringen togs upp."] }],
        decisions: ["Planeringen godkändes."],
        tasks: [{ owner: SCRIPTED.actionOwner, text: "Följa upp planeringen", due: null }],
        open_questions: [],
        // Nobody called anything a goal (0095): no suggestion.
        goals: [],
      };
    case "stadgar":
      return { items: ["Föregående protokoll", "Ekonomisk rapport"] };
    case "format-learn":
      return learnedFormat(text);
    case "stadgar-both":
      return { board: ["Föregående protokoll", "Ekonomisk rapport"], arsmote: ["Val av ordförande", "Verksamhetsberättelse"] };
    case "goals":
      return { goals: SCRIPTED.goals, explanation: "Målen bygger på vad ni har beslutat på era möten." };
    case "extract": {
      const date = text.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
      return {
        date,
        topics: ["Hackathon"],
        decisions: [{ text: "Hackathonet planeras till februari", topic: "Hackathon" }],
        tasks: [{ text: "Boka lokal till hackathonet", owner: "Anna Berg", done: false, topic: "Hackathon" }],
        reports: [],
        names: ["Anna Berg"],
      };
    }
    case "digest": {
      // Evidence must name meetings of the history (finalizeGoals drops the rest).
      const dates = [...new Set(text.match(/\d{4}-\d{2}-\d{2}/g) ?? [])].sort();
      const last = dates.at(-1) ?? null;
      return {
        goals: [
          {
            title: "Ett hackathon i februari",
            status: "current",
            why: "Det har tagits upp på flera möten.",
            earlier_names: [],
            first_mentioned: dates[0] ?? null,
            last_mentioned: last,
            evidence: dates.slice(-3).map((date) => ({ date, text: "Hackathonet planeras till februari." })),
          },
        ],
        explanation: "Målet bygger på era inlästa protokoll.",
      };
    }
    case "brief": {
      // Inför möten: picks the OLDEST three (the list is newest first), so a spec can tell a pick
      // from the template's newest-first fallback.
      const ids = [...text.matchAll(/^\[(d\d+)\] /gm)].map((m) => m[1]);
      return { ids: ids.reverse().slice(0, 3) };
    }
    case "roles": {
      const keys = [...new Set(text.match(/ag-\d+/g) ?? [])];
      return { roles: keys.map((key) => ({ key, role: "topic" })) };
    }
    case "memory": {
      // "Vad Claude ska veta" (0065): one line per scripted section, sourced from the newest meeting
      // it was sent, and one from a meeting it was NOT sent (the app must drop that line).
      const ids = [...text.matchAll(/<meeting id="([0-9a-f-]{36})"/g)].map((m) => m[1]);
      const m = SCRIPTED.memory;
      return {
        lines: ids.length
          ? [
              { section: "customers", text: m.customer, sources: [ids[0]] },
              { section: "glossary", text: m.glossary, sources: [ids[0]] },
              { section: "priorities", text: m.foreign, sources: ["00000000-0000-4000-8000-000000000000"] },
            ]
          : [],
      };
    }
    case "history-briefs": {
      // Kunder (0086): one subject per "Ämne/kund" in the history, its meetings, and its first task
      // as the card's dated line (a promise with its item reference). Dated facts only.
      const blocks = text.split(/\n(?=### M\d+ )/);
      const by = new Map<string, { refs: string[]; task: { ref: string; text: string } | null }>();
      for (const b of blocks) {
        const head = /^### (M\d+) .*?Ämne\/kund: ([^·\n]+)/m.exec(b);
        if (!head) continue;
        const name = head[2].trim();
        const entry = by.get(name) ?? { refs: [], task: null };
        entry.refs.push(head[1]);
        const task = /^Uppgifter:\n- (M\d+\.\d+) (?:\([^)]*\) )?(.+?)(?: \[[^\]]+\])?$/m.exec(b);
        if (task && !/\[(?:markerad|avbockad|klar)/.test(b.split(task[1])[1]?.split("\n")[0] ?? "")) entry.task = { ref: task[1], text: task[2] };
        by.set(name, entry);
      }
      return {
        subjects: [...by].map(([subject, e]) => ({
          subject,
          description: "Kund i testet",
          website: null,
          brief: `Ni har haft ${e.refs.length} möten med ${subject}.`,
          next: e.task ? { kind: "promise", text: `Du lovade: ${e.task.text}`.slice(0, 100), ref: e.task.ref } : null,
          watch: [],
          meetings: e.refs,
        })),
      };
    }
    case "tips":
      // "Tips från Claude": two pointers, the second over the 120-character line (the app cuts it).
      return { tips: [{ kind: "question", text: SCRIPTED.tips[0] }, { kind: "next", text: SCRIPTED.tips[1] }] };
    case "website-board":
      // The fake site's board, plus one name that is NOT on the site: the app must drop it.
      return text.includes(FAKE_BOARD[0].name) ? { board: [...FAKE_BOARD, { name: "Påhittad Persson", role: "Ledamot" }] } : { board: [] };
  }
}

/**
 * The learn step (lib/formats/learn.ts): a schema-valid profile built from the structure it was
 * sent (title, info labels, agenda heading, items, numbering, a tasks heading), so a template's
 * preview shows the uploaded file's own labels. An item named Övrigt/Övriga frågor goes last.
 */
function learnedFormat(text: string): unknown {
  type S = { title: string | null; headings: { text: string }[]; tableLabels: string[]; topItems: string[]; numbering: "numbered" | "paragraph" | "none" };
  const json = text.match(/<docs>\n([\s\S]*)\n<\/docs>/)?.[1];
  const s = ((json ? (JSON.parse(json) as S[]) : [])[0] ?? { title: null, headings: [], tableLabels: [], topItems: [], numbering: "none" }) as S;
  const heading = (re: RegExp) => s.headings.map((h) => h.text).find((h) => re.test(h)) ?? null;
  const tasks = heading(/^(att göra|uppgifter)/i);
  return {
    profile: {
      kind: "learned",
      title: s.title ?? "Protokoll",
      infoTable: s.tableLabels.length ? s.tableLabels : null,
      agendaHeading: heading(/^(agenda|dagordning)/i),
      fixedAgendaItems: s.topItems.slice(0, 12).map((label, i) => {
        const last = /^övrig/i.test(label);
        return { key: `item-${i + 1}`, label, role: last ? "other" : "procedural", position: last ? "last" : null };
      }),
      numbering: s.numbering,
      tasksSection: tasks ? { label: tasks, groupBy: "person" } : null,
      notesSection: null,
      decisionPrefix: "Beslut:",
      taskStyle: "role-first",
      tone: "full-sentences",
      signatures: null,
      requiredItems: [],
    },
    explanation: "Er mall börjar med en titel och en numrerad dagordning.",
    quality_note: "Simon Says skriver alltid ut ansvarig och datum på uppgifter.",
  };
}

export class ClaudeFake {
  readonly calls: ClaudeCall[] = [];
  readonly problems: { at: string; what: string }[] = [];

  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (req.method !== "POST" || path !== "v1/messages") {
      this.problems.push({ at: new Date().toISOString(), what: `claude: no route ${req.method} ${path}` });
      return send(res, 404, { type: "error", error: { type: "not_found_error", message: `fake claude: ${path}` } });
    }
    const body = JSON.parse((await readBody(req)).toString()) as Body;
    const system = systemText(body);
    const text = userText(body);
    const kind = KINDS.find(([p]) => system === p || system.startsWith(p.slice(0, 200)))?.[1];
    this.calls.push({ at: new Date().toISOString(), kind: kind ?? "unknown", text: text.slice(0, 2000) });
    if (!kind) {
      this.problems.push({ at: new Date().toISOString(), what: `claude: unscripted system prompt "${system.slice(0, 80)}"` });
      return send(res, 500, { type: "error", error: { type: "api_error", message: "fake claude: unscripted call" } });
    }
    const json = JSON.stringify(answer(kind, text));
    const usage = { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const message = { id: `msg_e2e_${this.calls.length}`, type: "message", role: "assistant", model: "claude-e2e-fake", stop_sequence: null };
    if (!body.stream) {
      return send(res, 200, { ...message, content: [{ type: "text", text: json }], stop_reason: "end_turn", usage });
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const event = (type: string, data: unknown) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`);
    event("message_start", { message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } } });
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text: json } });
    event("content_block_stop", { index: 0 });
    event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: usage.output_tokens } });
    event("message_stop", {});
    res.end();
  }
}
