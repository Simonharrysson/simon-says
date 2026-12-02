// Briefs eval grading (0083). An LLM grader judges what code can't (is a line true today, does it
// match a known line, is a brief claim supported by the notes); the code scores it, checks sources
// against the known lines and applies the traps regardless of the grader.

import { z } from "zod";
import type { NotesClient, NotesUsage } from "@/lib/notes/engine";
import { oneShot } from "@/lib/notes/oneshot";
import { inferred } from "@/lib/history/briefs-input";
import type { Brief } from "@/lib/history/types";
import { EXPECTED_NEXT, KNOWN, MEETINGS, SUBJECTS, TODAY, TRAPS, type SubjectKey } from "./briefs-fixtures";

export const GRADER_SYSTEM = `You grade the output of a system that writes short briefs about customers and subjects from meeting notes. You get the original notes (with ids and dates; "Simon Says" meetings come from the app), today's date, a list of KNOWN facts, and what the user sees: per subject a description, the brief's sentences, and dated lines ("23 nov: …", the date is the source meeting's). Be strict and literal: the product's rule is ONLY CERTAIN CLAIMS.

1. For every CLAIM (id C1, C2…: each description, each brief sentence, each line WITH its date), decide supported: true only if the notes state it. It is UNSUPPORTED if it:
- adds anything the notes don't say (facts, numbers, roles, dates, names, world knowledge, descriptions);
- states or implies a status the notes don't state: late/overdue/försenat, soon/snart, "dags att", "väntar", "inte gjort", "ännu inte", "fortfarande", or that something was or wasn't done, sent or received (unless a task is marked done or a LATER meeting says so);
- editorialises or guesses what someone expects, wants or feels ("Nu väntar Sara på …", "Det är viktigt att …");
- has the wrong date for where the fact comes from.
Simple date arithmetic from dates in the notes counts as supported. Give a short reason for every unsupported claim.

2. For every LINE (also listed with id L1, L2…): known = the id of the KNOWN fact it expresses, or null; useful = true unless it is trivial or about something finished (a kept promise, a held demo, a launched website).

3. For every subject: has_relationship = the brief conveys the expected relationship; has_status = the brief and its lines convey the expected status (the gist).

Return JSON only.`;

const GraderSchema = z.object({
  claims: z.array(z.object({ id: z.string(), supported: z.boolean(), reason: z.string() })),
  lines: z.array(z.object({ id: z.string(), known: z.string().nullable(), useful: z.boolean() })),
  briefs: z.array(z.object({ subject: z.string(), has_relationship: z.boolean(), has_status: z.boolean() })),
});
export type GraderAnswer = z.infer<typeof GraderSchema>;

const GRADER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["claims", "lines", "briefs"],
  properties: {
    claims: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["id", "supported", "reason"], properties: { id: { type: "string" }, supported: { type: "boolean" }, reason: { type: "string" } } },
    },
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "known", "useful"],
        properties: { id: { type: "string" }, known: { anyOf: [{ type: "string" }, { type: "null" }] }, useful: { type: "boolean" } },
      },
    },
    briefs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["subject", "has_relationship", "has_status"],
        properties: { subject: { type: "string" }, has_relationship: { type: "boolean" }, has_status: { type: "boolean" } },
      },
    },
  },
} as const;

export interface Line {
  id: string;
  subject: string;
  role: "next" | "watch";
  text: string;
  /** Fixture meeting id of the source. */
  source: string;
  /** The source meeting's date (YYYY-MM-DD): shown before the line. */
  date: string;
}

export interface Claim {
  id: string;
  subject: string;
  /** What the user reads. */
  text: string;
}

const SV_MONTHS = ["jan", "feb", "mars", "apr", "maj", "juni", "juli", "aug", "sep", "okt", "nov", "dec"];
const svDate = (d: string) => `${Number(d.slice(8, 10))} ${SV_MONTHS[Number(d.slice(5, 7)) - 1]}`;

/** Every claim the user reads: descriptions, brief sentences, and each line with its date. */
export function claimsOf(briefs: Brief[]): Claim[] {
  const out: Claim[] = [];
  const add = (subject: string, text: string) => out.push({ id: `C${out.length + 1}`, subject, text });
  for (const b of briefs) {
    if (b.description) add(b.subject, `(beskrivning) ${b.description}`);
    for (const s of b.brief.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? []) add(b.subject, s.trim());
    for (const l of [b.next, ...b.watch]) if (l) add(b.subject, `${svDate(l.source.date)}: ${l.text}`);
  }
  return out;
}

/** The briefs' lines, numbered L1… (fixture ids come back from the history ids). */
export function linesOf(briefs: Brief[]): Line[] {
  const out: Line[] = [];
  for (const b of briefs) {
    for (const [role, l] of [["next", b.next], ...b.watch.map((w) => ["watch", w] as const)] as const) {
      if (l) out.push({ id: `L${out.length + 1}`, subject: b.subject, role: role as "next" | "watch", text: l.text, source: l.source.id, date: l.source.date });
    }
  }
  return out;
}

export function graderUserText(briefs: Brief[], lines: Line[], notes: { id: string; title: string; text: string }[] = MEETINGS): string {
  const claims = claimsOf(briefs);
  return [
    `Today: ${TODAY}`,
    "",
    "NOTES:",
    ...notes.map((m) => `--- ${m.id} · ${m.title}\n${m.text}`),
    "",
    "KNOWN facts:",
    ...KNOWN.map((k) => `- ${k.id}: ${k.says}`),
    "",
    "EXPECTED (what a good brief conveys; other wording is fine):",
    ...Object.entries(SUBJECTS).map(([k, v]) => `- ${k}: relationship: ${v.relationship}; status: ${v.status}`),
    "",
    "CLAIMS (what the user reads):",
    ...claims.map((c) => `- ${c.id} [${c.subject}]: ${c.text}`),
    "",
    "LINES:",
    ...lines.map((l) => `- ${l.id} [${l.subject}, ${l.role}, source ${l.source}]: ${svDate(l.date)}: ${l.text}`),
  ].join("\n");
}

export async function gradeWithModel(briefs: Brief[], client: NotesClient, notes?: { id: string; title: string; text: string }[]): Promise<{ answer: GraderAnswer; usage: NotesUsage } | { error: string; usage: NotesUsage | null }> {
  const lines = linesOf(briefs);
  const res = await oneShot({
    label: "briefs grader",
    system: GRADER_SYSTEM,
    user: graderUserText(briefs, lines, notes),
    jsonSchema: GRADER_JSON_SCHEMA,
    schema: GraderSchema,
    effort: "medium",
    maxTokens: 16_000,
    timeoutMs: 120_000,
    orgId: null,
    client,
    checkSpend: false,
  });
  if (!res.ok) return { error: res.reason, usage: "usage" in res ? (res.usage ?? null) : null };
  return { answer: res.value, usage: res.usage };
}

const subjectKey = (name: string): SubjectKey | null => (Object.keys(SUBJECTS) as SubjectKey[]).find((k) => SUBJECTS[k].match.test(name)) ?? null;

export interface Score {
  lines: number;
  correctLines: number;
  precision: number;
  requiredFound: string[];
  requiredMissed: string[];
  recall: number;
  nextCorrect: Record<SubjectKey, boolean>;
  claims: number;
  /** THE number (0086): claims the grader found unsupported, plus any inference word (code), plus traps. Target 0. */
  unsupported: number;
  unsupportedClaims: string[];
  useful: number;
  extraSubjects: string[];
  problems: string[];
}

/**
 * Unsupported claims (the hard rule): every claim the grader judged unsupported, every claim with
 * an inference word (INFERENCE, whatever the grader says) and every line that hits a trap. Then
 * precision (lines useful, supported, from a right source when they match a known fact), recall of
 * the required known facts, the right card line ("Nästa"), and usefulness per expected subject.
 */
export function score(briefs: Brief[], grader: GraderAnswer): Score {
  const lines = linesOf(briefs);
  const claims = claimsOf(briefs);
  const byClaim = new Map(grader.claims.map((c) => [c.id, c]));
  const verdicts = new Map(grader.lines.map((l) => [l.id, l]));
  const problems: string[] = [];
  const unsupportedClaims: string[] = [];
  const unsupportedLineText = new Set<string>();
  for (const c of claims) {
    const g = byClaim.get(c.id);
    const word = inferred(c.text);
    if (g?.supported && !word) continue;
    unsupportedClaims.push(`${c.id} [${c.subject}] "${c.text}": ${word ? "inference word" : g ? g.reason : "not graded"}`);
    unsupportedLineText.add(`${c.subject}|${c.text}`);
  }
  const found = new Set<string>();
  let correct = 0;
  const correctKnown = new Map<string, string | null>();
  for (const l of lines) {
    const v = verdicts.get(l.id);
    const trap = TRAPS.find((t) => t.match.test(`${l.subject} ${l.text}`));
    if (trap) unsupportedClaims.push(`${l.id} [${l.subject}] "${l.text}": trap ${trap.id}`);
    const known = v?.known ? KNOWN.find((k) => k.id === v.known) : undefined;
    const key = subjectKey(l.subject);
    const supported = !unsupportedLineText.has(`${l.subject}|${svDate(l.date)}: ${l.text}`);
    let ok = Boolean(v?.useful) && supported && !trap;
    if (ok && known && (!known.sources.includes(l.source) || known.subject !== key)) {
      ok = false;
      problems.push(`${l.id} "${l.text}": matches ${known.id} but source ${l.source} / subject ${l.subject}`);
    }
    if (!ok && !trap && supported) problems.push(`${l.id} [${l.subject}] "${l.text}": ${v ? "not useful" : "not graded"}`);
    if (ok) {
      correct++;
      if (known) found.add(known.id);
    }
    correctKnown.set(l.id, ok && known ? known.id : null);
  }
  const required = KNOWN.filter((k) => k.required).map((k) => k.id);
  const nextCorrect = {} as Record<SubjectKey, boolean>;
  const usefulOk: boolean[] = [];
  for (const k of Object.keys(SUBJECTS) as SubjectKey[]) {
    const b = briefs.find((x) => subjectKey(x.subject) === k);
    const nextLine = b ? lines.find((l) => l.subject === b.subject && l.role === "next") : undefined;
    const knownId = nextLine ? correctKnown.get(nextLine.id) : null;
    nextCorrect[k] = Boolean(knownId && EXPECTED_NEXT[k].includes(knownId));
    // The grader may name the subject as the brief does or by its key.
    const g = b ? grader.briefs.find((x) => x.subject === b.subject || x.subject === k || subjectKey(x.subject) === k) : undefined;
    if (!b) problems.push(`missing subject: ${k}`);
    else if (!nextCorrect[k]) problems.push(`${b.subject}: card line "${b.next?.text ?? "(none)"}" is not one of ${EXPECTED_NEXT[k].join(", ")}`);
    usefulOk.push(Boolean(b && g?.has_relationship && g.has_status && nextCorrect[k]));
  }
  const extraSubjects = briefs.filter((b) => !subjectKey(b.subject)).map((b) => b.subject);
  for (const s of extraSubjects) problems.push(`extra subject: ${s}`);
  return {
    lines: lines.length,
    correctLines: correct,
    precision: lines.length ? correct / lines.length : 1,
    requiredFound: required.filter((r) => found.has(r)),
    requiredMissed: required.filter((r) => !found.has(r)),
    recall: required.filter((r) => found.has(r)).length / required.length,
    nextCorrect,
    claims: claims.length,
    unsupported: unsupportedClaims.length,
    unsupportedClaims,
    useful: usefulOk.filter(Boolean).length / usefulOk.length,
    extraSubjects,
    problems,
  };
}

