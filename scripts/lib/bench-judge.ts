// The bench's judge (scripts/bench.ts): a cheap model matches the engine's items to the gold items
// by MEANING ONLY. It never sees a category, so a task the engine wrote from a suggestion still
// matches that suggestion, which is exactly the error the bench must show. Both lists get neutral
// ids (G1…, N1…) so a source's own ids can never collide. Code enforces the rest (valid ids, each
// prediction at most once: bench-score.ts validMatches). Verdicts are cached by a hash of the
// prompt version and both item lists, so a rescore is $0 and stable. Pure apart from the cache I/O.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { GoldItem } from "./bench-gold";
import type { Match, Pred } from "./bench-score";

/** Bump when the prompt or schema changes (old cache entries then stop matching). */
export const JUDGE_VERSION = "bench-judge-v4";
export const JUDGE_MODEL = "claude-haiku-5-5";
/** Medium: at low effort the judge left obvious pairs unmatched (2026-12-05 baseline). */
export const JUDGE_EFFORT = "medium" as const;

export const JUDGE_SYSTEM = `You compare two lists of items from the same meeting.
List G is the reference: what really came out of the meeting (things people took on, decisions, proposals, open questions, dates).
List N is what a note-taking tool wrote down (tasks and decisions).

Pair an N item with a G item when both are about the SAME concrete thing: the same piece of work, the same choice, the same question or the same date.
- Match on content only. An N task "Anna: send the budget" matches a G item "Someone proposed that Anna sends the budget" even though one is a task and the other only a proposal; that difference is measured elsewhere.
- Wording, language (Swedish/English), detail level and the owner may differ. A different owner never prevents a pair.
- Each N item appears in at most one pair. A G item may be paired with several N items when N splits it into parts (G "the remote gets an LCD screen and rubber buttons"; N "LCD screen" and N "rubber buttons"). An N item that bundles several G items: pair it with the closest one only.
- Do not pair items that merely share a topic or a word.
For each pair, due_match: "yes" if the G item has a date or deadline and the N item (its text or due) gives the same one, "no" if G has one and N gives none or another, "n/a" if G has none.
Answer with JSON only.`;

/**
 * The answer's shape, with the ids of THIS call as enums: constrained decoding can then only name
 * real items (at medium effort the judge sometimes answered with the items' text instead).
 */
export function judgeSchema(goldCount: number, predCount: number) {
  const ids = (prefix: string, n: number) => Array.from({ length: Math.max(1, n) }, (_, i) => `${prefix}${i + 1}`);
  return {
    type: "object",
    properties: {
      pairs: {
        type: "array",
        items: {
          type: "object",
          properties: {
            n: { type: "string", enum: ids("N", predCount) },
            g: { type: "string", enum: ids("G", goldCount) },
            due_match: { type: "string", enum: ["yes", "no", "n/a"] },
          },
          required: ["n", "g", "due_match"],
          additionalProperties: false,
        },
      },
    },
    required: ["pairs"],
    additionalProperties: false,
  };
}

export const JudgeOutput = z.object({ pairs: z.array(z.object({ n: z.string(), g: z.string(), due_match: z.enum(["yes", "no", "n/a"]) })) });
export type JudgeOutput = z.infer<typeof JudgeOutput>;

/** The judge's ids: gold G1…, predictions N1…, in list order. */
const gId = (i: number) => `G${i + 1}`;
const nId = (i: number) => `N${i + 1}`;

/** What the judge sees of a gold item: no category, no quote. */
const goldLine = (g: GoldItem, i: number) => `${gId(i)}: ${g.text}${g.owner ? ` (owner: ${g.owner})` : ""}${g.due ? ` (date: ${g.due})` : ""}`;
const predLine = (p: Pred, i: number) => `${nId(i)}: ${p.text}${p.owner ? ` (owner: ${p.owner})` : ""}${p.due ? ` (due: ${p.due})` : ""}`;

export function judgeUser(gold: GoldItem[], preds: Pred[]): string {
  return `<G>\n${gold.map(goldLine).join("\n") || "(empty)"}\n</G>\n\n<N>\n${preds.map(predLine).join("\n") || "(empty)"}\n</N>`;
}

/** The judge's pairs back on the real ids; unknown ids are dropped. */
export function toMatches(out: JudgeOutput, gold: GoldItem[], preds: Pred[]): Match[] {
  const g = new Map(gold.map((x, i) => [gId(i), x.id]));
  const n = new Map(preds.map((x, i) => [nId(i), x.id]));
  // An answer that quotes an item's text instead of its id still names it (old cache entries).
  const byText = <T extends { text: string; id: string }>(xs: T[], s: string) => xs.find((x) => s.trim().startsWith(x.text.trim()))?.id;
  return out.pairs.flatMap((x) => {
    const pred = n.get(x.n.trim().toUpperCase()) ?? byText(preds, x.n);
    const goldId = g.get(x.g.trim().toUpperCase()) ?? byText(gold, x.g);
    return pred && goldId ? [{ pred, gold: goldId, dueMatch: x.due_match === "n/a" ? null : x.due_match === "yes" }] : [];
  });
}

export function cacheKey(gold: GoldItem[], preds: Pred[]): string {
  const g = gold.map(({ text, owner, due }) => ({ text, owner: owner ?? null, due: due ?? null }));
  const p = preds.map(({ text, owner, due }) => ({ text, owner, due }));
  return createHash("sha256").update(JSON.stringify([JUDGE_VERSION, JUDGE_MODEL, JUDGE_EFFORT, JUDGE_SYSTEM, g, p])).digest("hex").slice(0, 32);
}

export function readCache(dir: string, key: string): JudgeOutput | null {
  const f = join(dir, `${key}.json`);
  if (!existsSync(f)) return null;
  const parsed = JudgeOutput.safeParse(JSON.parse(readFileSync(f, "utf8")));
  return parsed.success ? parsed.data : null;
}

export function writeCache(dir: string, key: string, out: JudgeOutput): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${key}.json`), JSON.stringify(out));
}
