// The bench's scoring (scripts/bench.ts): the engine's final notes mapped onto the six categories,
// matched against the gold (each prediction to at most one gold item) (by the judge, bench-judge.ts), counted per category. Pure:
// no API, unit-tested in bench.test.ts.
//
// The engine has no categories: a task (section "action") is a commitment, the recorder's when its
// owner is the recorder (lib/privat/owner.ts, as Hem decides "mine"; no owner is never mine),
// anyone else's otherwise; a decision is a decision. Notes, "now" and attendees are not scored.
// So the engine can never produce `suggestion`, `open_question` or `date`, nor `claude_can_start`:
// those show as "n/a (not produced)", never 0 %.

import type { NotesItem } from "@/lib/notes/schema";
import { isUserOwner } from "@/lib/privat/owner";
import { CATEGORIES, isCommitment, type Category, type Gold } from "./bench-gold";

export interface Pred {
  id: string;
  category: Category;
  text: string;
  owner: string | null;
  due: string | null;
}

/** Categories the engine can output today. */
export const PRODUCED: readonly Category[] = ["my_commitment", "other_commitment", "decision"];

export function predictedFrom(items: NotesItem[], me: string | null): Pred[] {
  const out: Pred[] = [];
  for (const i of items) {
    // A task's copy in the tasks section (topic Docs) is the same task.
    if (i.copyOf || i.carried) continue;
    if (i.section === "action") {
      const owner = i.owner?.trim() || null;
      out.push({ id: i.id, category: isUserOwner(owner, me) ? "my_commitment" : "other_commitment", text: i.text, owner, due: i.due?.trim() || null });
    } else if (i.section === "decision") {
      out.push({ id: i.id, category: "decision", text: i.text, owner: null, due: null });
    }
  }
  return out;
}

/** One judged pair. `dueMatch`: the gold has a date and the prediction states the same one (null: gold has none). */
export interface Match {
  pred: string;
  gold: string;
  dueMatch: boolean | null;
}

/**
 * Keep only valid ids and each prediction at most once (first wins). A gold item may take several
 * predictions: the engine often splits what a summary-style gold bundles in one sentence, and each
 * part is supported. Recall counts a gold item once; extra parts are counted as `splits`.
 */
export function validMatches(matches: Match[], predIds: Iterable<string>, goldIds: Iterable<string>): Match[] {
  const preds = new Set(predIds);
  const golds = new Set(goldIds);
  const usedP = new Set<string>();
  const out: Match[] = [];
  for (const m of matches) {
    if (!preds.has(m.pred) || !golds.has(m.gold) || usedP.has(m.pred)) continue;
    usedP.add(m.pred);
    out.push(m);
  }
  return out;
}

const normName = (s: string) => s.normalize("NFC").toLowerCase().replace(/[.,:;!()]+/g, " ").replace(/\s+/g, " ").trim();

/** Same person: equal names, or one is the other's first name; "jag"/"me" for the recorder. */
export function sameOwner(pred: string | null, gold: string | null, me: string | null): boolean {
  if (!pred || !gold) return !pred && !gold;
  if (me && isUserOwner(gold, me)) return isUserOwner(pred, me);
  const p = normName(pred);
  const g = normName(gold);
  return p === g || p === g.split(" ")[0] || g === p.split(" ")[0];
}

/** pred/gold: counts; tpPred: predictions matched to a gold of the same category; tpGold: gold items matched by one or more. */
export type Cell = { pred: number; gold: number; tpPred: number; tpGold: number };

export interface Counts {
  /** Per category: predicted, gold, matched with the same category. */
  byCategory: Record<Category, Cell>;
  /** Commitments as one category (an owner error is not counted twice). */
  commitment: Cell;
  /** Matched commitment pairs with a gold owner: owner right. */
  owner: { ok: number; total: number };
  /** Matched pairs whose gold has a date: date right. */
  date: { ok: number; total: number };
  /** The headline error: a predicted task matched to a gold suggestion. */
  suggestionToTask: number;
  /** A predicted decision matched to a gold suggestion. */
  suggestionToDecision: number;
  /** A predicted task matched to a gold open question. */
  questionToTask: number;
  /** A predicted task that matches nothing in the gold. */
  unsupportedTask: number;
  /** A predicted decision that matches nothing in the gold. */
  unsupportedDecision: number;
  /** Predictions beyond the first matched to the same gold item (a split, or a duplicate). */
  splits: number;
  /** Gold commitments with claude_can_start (the engine has no such flag yet). */
  claudeCanStart: number;
  /** Gold category (or "none") → predicted category (or "missed") → count. */
  confusion: Record<string, Record<string, number>>;
  meetings: number;
}

export const emptyCounts = (): Counts => ({
  byCategory: Object.fromEntries(CATEGORIES.map((c) => [c, { pred: 0, gold: 0, tpPred: 0, tpGold: 0 }])) as Record<Category, Cell>,
  commitment: { pred: 0, gold: 0, tpPred: 0, tpGold: 0 },
  owner: { ok: 0, total: 0 },
  date: { ok: 0, total: 0 },
  suggestionToTask: 0,
  suggestionToDecision: 0,
  questionToTask: 0,
  unsupportedTask: 0,
  unsupportedDecision: 0,
  splits: 0,
  claudeCanStart: 0,
  confusion: {},
  meetings: 0,
});

/** What went wrong in one meeting, as ids (for the details list). */
export interface Errors {
  suggestionToTask: { pred: string; gold: string }[];
  unsupported: string[];
  missed: string[];
  wrongOwner: { pred: string; gold: string }[];
  wrongDate: { pred: string; gold: string }[];
}

export function scoreMeeting(gold: Gold, preds: Pred[], matches: Match[]): { counts: Counts; errors: Errors } {
  const c = emptyCounts();
  c.meetings = 1;
  const ms = validMatches(
    matches,
    preds.map((p) => p.id),
    gold.items.map((g) => g.id),
  );
  const predOf = new Map(preds.map((p) => [p.id, p]));
  const goldOf = new Map(gold.items.map((g) => [g.id, g]));
  const matchedP = new Map(ms.map((m) => [m.pred, m]));
  const matchedG = new Set(ms.map((m) => m.gold));
  const matchedFirst = new Map<string, string>();
  for (const m of ms) if (!matchedFirst.has(m.gold)) matchedFirst.set(m.gold, m.pred);
  const errors: Errors = { suggestionToTask: [], unsupported: [], missed: [], wrongOwner: [], wrongDate: [] };
  const bump = (g: string, p: string) => {
    c.confusion[g] ??= {};
    c.confusion[g][p] = (c.confusion[g][p] ?? 0) + 1;
  };

  for (const p of preds) {
    c.byCategory[p.category].pred++;
    if (isCommitment(p.category)) c.commitment.pred++;
  }
  for (const g of gold.items) {
    c.byCategory[g.category].gold++;
    if (isCommitment(g.category)) c.commitment.gold++;
    if (g.claude_can_start) c.claudeCanStart++;
    if (!matchedG.has(g.id)) {
      bump(g.category, "missed");
      errors.missed.push(g.id);
    }
  }
  const hitG = new Set<string>();
  const hitGCommit = new Set<string>();
  for (const m of ms) {
    const p = predOf.get(m.pred)!;
    const g = goldOf.get(m.gold)!;
    bump(g.category, p.category);
    if (matchedFirst.get(m.gold) !== m.pred) c.splits++;
    if (p.category === g.category) {
      c.byCategory[p.category].tpPred++;
      if (!hitG.has(g.id)) c.byCategory[g.category].tpGold++;
      hitG.add(g.id);
    }
    if (isCommitment(p.category) && isCommitment(g.category)) {
      c.commitment.tpPred++;
      if (!hitGCommit.has(g.id)) c.commitment.tpGold++;
      hitGCommit.add(g.id);
      if (g.owner) {
        c.owner.total++;
        if (sameOwner(p.owner, g.owner, gold.me)) c.owner.ok++;
        else errors.wrongOwner.push({ pred: p.id, gold: g.id });
      }
    }
    if (g.due) {
      c.date.total++;
      // The same words need no judge (it sometimes says "no" to "torsdag" vs "torsdag").
      if (m.dueMatch || (p.due !== null && normName(p.due) === normName(g.due))) c.date.ok++;
      else errors.wrongDate.push({ pred: p.id, gold: g.id });
    }
    if (g.category === "suggestion" && isCommitment(p.category)) {
      c.suggestionToTask++;
      errors.suggestionToTask.push({ pred: p.id, gold: g.id });
    }
    if (g.category === "suggestion" && p.category === "decision") c.suggestionToDecision++;
    if (g.category === "open_question" && isCommitment(p.category)) c.questionToTask++;
  }
  for (const p of preds) {
    if (matchedP.has(p.id)) continue;
    bump("none", p.category);
    errors.unsupported.push(p.id);
    if (isCommitment(p.category)) c.unsupportedTask++;
    else if (p.category === "decision") c.unsupportedDecision++;
  }
  return { counts: c, errors };
}

export function addCounts(a: Counts, b: Counts): Counts {
  const out = emptyCounts();
  const cell = (x: Cell, y: Cell): Cell => ({ pred: x.pred + y.pred, gold: x.gold + y.gold, tpPred: x.tpPred + y.tpPred, tpGold: x.tpGold + y.tpGold });
  for (const k of CATEGORIES) out.byCategory[k] = cell(a.byCategory[k], b.byCategory[k]);
  out.commitment = cell(a.commitment, b.commitment);
  out.owner = { ok: a.owner.ok + b.owner.ok, total: a.owner.total + b.owner.total };
  out.date = { ok: a.date.ok + b.date.ok, total: a.date.total + b.date.total };
  for (const k of ["suggestionToTask", "suggestionToDecision", "questionToTask", "unsupportedTask", "unsupportedDecision", "splits", "claudeCanStart", "meetings"] as const) out[k] = a[k] + b[k];
  for (const src of [a.confusion, b.confusion])
    for (const [g, row] of Object.entries(src)) for (const [p, n] of Object.entries(row)) (out.confusion[g] ??= {})[p] = (out.confusion[g][p] ?? 0) + n;
  return out;
}

export const sumCounts = (cs: Counts[]) => cs.reduce(addCounts, emptyCounts());

/** A ratio, or null when undefined (nothing to divide by). */
export const ratio = (num: number, den: number): number | null => (den ? num / den : null);

export interface Metrics {
  /** Per category; null: undefined (nothing predicted / no gold) or not produced by the engine. */
  precision: Record<Category, number | null>;
  recall: Record<Category, number | null>;
  commitmentPrecision: number | null;
  commitmentRecall: number | null;
  ownerAccuracy: number | null;
  dateAccuracy: number | null;
  suggestionToTask: number;
  unsupportedTask: number;
  /** Of all predicted tasks, the share that was a gold suggestion or nothing at all. */
  falseTaskRate: number | null;
}

export function metrics(c: Counts): Metrics {
  const precision = {} as Record<Category, number | null>;
  const recall = {} as Record<Category, number | null>;
  for (const k of CATEGORIES) {
    const produced = PRODUCED.includes(k);
    precision[k] = produced ? ratio(c.byCategory[k].tpPred, c.byCategory[k].pred) : null;
    recall[k] = produced ? ratio(c.byCategory[k].tpGold, c.byCategory[k].gold) : null;
  }
  return {
    precision,
    recall,
    commitmentPrecision: ratio(c.commitment.tpPred, c.commitment.pred),
    commitmentRecall: ratio(c.commitment.tpGold, c.commitment.gold),
    ownerAccuracy: ratio(c.owner.ok, c.owner.total),
    dateAccuracy: ratio(c.date.ok, c.date.total),
    suggestionToTask: c.suggestionToTask,
    unsupportedTask: c.unsupportedTask,
    falseTaskRate: ratio(c.suggestionToTask + c.unsupportedTask, c.commitment.pred),
  };
}

/** min/mean/max over runs (nulls skipped); null when no run has a value. */
export function spread(xs: (number | null)[]): { min: number; mean: number; max: number } | null {
  const v = xs.filter((x): x is number => x !== null && !Number.isNaN(x));
  if (!v.length) return null;
  return { min: Math.min(...v), mean: v.reduce((s, x) => s + x, 0) / v.length, max: Math.max(...v) };
}
