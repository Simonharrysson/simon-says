// Briefs eval grading (0083). An LLM grader judges what code can't (is a line true today, does it
// match a known line, is a brief claim supported by the notes); the code scores it, checks sources
// against the known lines and applies the traps regardless of the grader.

import { z } from "zod";
import type { NotesClient, NotesUsage } from "@/lib/notes/engine";
import { oneShot } from "@/lib/notes/oneshot";
import type { Brief } from "@/lib/history/types";
import { EXPECTED_NEXT, KNOWN, MEETINGS, SUBJECTS, TODAY, TRAPS, type SubjectKey } from "./briefs-fixtures";

export const GRADER_SYSTEM = `You grade the output of a system that writes short briefs about customers and subjects from meeting notes. You get the original notes (with ids and dates), today's date, a list of KNOWN facts that are true today, and the briefs. Be strict and literal.

For every LINE (id L1, L2…), decide:
- verdict: "true_now" (supported by the notes and still true and relevant today), "false" (not supported, wrong, or contradicted), "stale" (was true once but no longer is today: done, passed, replaced) or "trivial" (true but not worth acting on).
- known: the id of the KNOWN fact the line expresses, or null.

For every BRIEF (subject, description, brief text, and its Nästa line): list every claim in the description or the brief that the notes do NOT support (invented facts, wrong numbers, roles, dates or descriptions; general world knowledge not in the notes counts as unsupported). Simple date arithmetic from dates in the notes (six weeks from 20 Oct is 1 Dec) counts as supported. Then: has_relationship = the brief conveys the expected relationship (the user's role or side); has_status = the brief together with its Nästa line conveys where things stand now (the gist of the expected status; not every detail).

Return JSON only.`;

const GraderSchema = z.object({
  lines: z.array(z.object({ id: z.string(), verdict: z.enum(["true_now", "false", "stale", "trivial"]), known: z.string().nullable() })),
  briefs: z.array(z.object({ subject: z.string(), unsupported: z.array(z.string()), has_relationship: z.boolean(), has_status: z.boolean() })),
});
export type GraderAnswer = z.infer<typeof GraderSchema>;

const GRADER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["lines", "briefs"],
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "verdict", "known"],
        properties: { id: { type: "string" }, verdict: { type: "string", enum: ["true_now", "false", "stale", "trivial"] }, known: { anyOf: [{ type: "string" }, { type: "null" }] } },
      },
    },
    briefs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["subject", "unsupported", "has_relationship", "has_status"],
        properties: { subject: { type: "string" }, unsupported: { type: "array", items: { type: "string" } }, has_relationship: { type: "boolean" }, has_status: { type: "boolean" } },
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
}

/** The briefs' lines, numbered L1… (fixture ids come back from the history ids). */
export function linesOf(briefs: Brief[]): Line[] {
  const out: Line[] = [];
  for (const b of briefs) {
    for (const [role, l] of [["next", b.next], ...b.watch.map((w) => ["watch", w] as const)] as const) {
      if (l) out.push({ id: `L${out.length + 1}`, subject: b.subject, role: role as "next" | "watch", text: l.text, source: l.source.id });
    }
  }
  return out;
}

export function graderUserText(briefs: Brief[], lines: Line[]): string {
  return [
    `Today: ${TODAY}`,
    "",
    "NOTES:",
    ...MEETINGS.map((m) => `--- ${m.id} · ${m.title}\n${m.text}`),
    "",
    "KNOWN facts (true today):",
    ...KNOWN.map((k) => `- ${k.id}: ${k.says}`),
    "",
    "EXPECTED briefs (what a good brief conveys; other wording is fine):",
    ...Object.entries(SUBJECTS).map(([k, v]) => `- ${k}: relationship: ${v.relationship}; status: ${v.status}`),
    "",
    "BRIEFS:",
    ...briefs.map((b) => `- ${b.subject}${b.description ? ` · ${b.description}` : ""}: ${b.brief}${b.next ? ` Nästa: ${b.next.text}` : ""}`),
    "",
    "LINES:",
    ...lines.map((l) => `- ${l.id} [${l.subject}, ${l.role}, source ${l.source}]: ${l.text}`),
  ].join("\n");
}

export async function gradeWithModel(briefs: Brief[], client: NotesClient): Promise<{ answer: GraderAnswer; usage: NotesUsage } | { error: string; usage: NotesUsage | null }> {
  const lines = linesOf(briefs);
  const res = await oneShot({
    label: "briefs grader",
    system: GRADER_SYSTEM,
    user: graderUserText(briefs, lines),
    jsonSchema: GRADER_JSON_SCHEMA,
    schema: GraderSchema,
    effort: "low",
    maxTokens: 8_000,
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
  faithful: number;
  useful: number;
  extraSubjects: string[];
  problems: string[];
}

/**
 * Precision: lines judged true_now, not a trap, and (when they match a known line) from one of its
 * source meetings, over all lines. Recall: required known lines expressed by a correct line of the
 * right subject. Faithfulness: briefs with no unsupported claim. Usefulness: expected subjects
 * with relationship, status and a correct "Nästa".
 */
export function score(briefs: Brief[], grader: GraderAnswer): Score {
  const lines = linesOf(briefs);
  const verdicts = new Map(grader.lines.map((l) => [l.id, l]));
  const problems: string[] = [];
  const found = new Set<string>();
  let correct = 0;
  const correctKnown = new Map<string, string | null>();
  for (const l of lines) {
    const v = verdicts.get(l.id);
    const trap = TRAPS.find((t) => t.match.test(l.text));
    const known = v?.known ? KNOWN.find((k) => k.id === v.known) : undefined;
    const key = subjectKey(l.subject);
    let ok = v?.verdict === "true_now" && !trap;
    if (ok && known && (!known.sources.includes(l.source) || known.subject !== key)) {
      ok = false;
      problems.push(`${l.id} "${l.text}": matches ${known.id} but source ${l.source} / subject ${l.subject}`);
    }
    if (!ok) problems.push(`${l.id} [${l.subject}] "${l.text}": ${trap ? `trap ${trap.id}` : (v?.verdict ?? "not graded")}`);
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
    const g = b ? grader.briefs.find((x) => x.subject === b.subject) : undefined;
    if (!b) problems.push(`missing subject: ${k}`);
    else if (!nextCorrect[k]) problems.push(`${b.subject}: Nästa "${b.next?.text ?? "(none)"}" is not one of ${EXPECTED_NEXT[k].join(", ")}`);
    usefulOk.push(Boolean(b && g?.has_relationship && g.has_status && nextCorrect[k]));
  }
  const faithfulOk = briefs.map((b) => {
    const g = grader.briefs.find((x) => x.subject === b.subject);
    if (g?.unsupported.length) problems.push(`${b.subject}: unsupported ${JSON.stringify(g.unsupported)}`);
    return Boolean(g && g.unsupported.length === 0);
  });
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
    faithful: faithfulOk.length ? faithfulOk.filter(Boolean).length / faithfulOk.length : 0,
    useful: usefulOk.filter(Boolean).length / usefulOk.length,
    extraSubjects,
    problems,
  };
}
