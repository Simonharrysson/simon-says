// The bench's gold labels (scripts/bench.ts): what a meeting really produced, in six categories, so
// the notes engine can be scored on writing down only real commitments. One schema for every source
// (AMI, Simon's own meetings, invented fixtures). Pure: no API, unit-tested in bench.test.ts.

export const CATEGORIES = ["my_commitment", "other_commitment", "decision", "suggestion", "open_question", "date"] as const;
export type Category = (typeof CATEGORIES)[number];

export const COMMITMENTS: readonly Category[] = ["my_commitment", "other_commitment"];
export const isCommitment = (c: Category) => COMMITMENTS.includes(c);

/**
 * How far a gold file can be trusted:
 * - `reviewed`: a person checked every label;
 * - `draft – unreviewed`: drafted by a model, nobody has checked it yet (never a baseline);
 * - `coarse`: derived from another annotation (AMI's abstractive summaries), see `notes`.
 */
export const STATUSES = ["reviewed", "draft – unreviewed", "coarse"] as const;
export type GoldStatus = (typeof STATUSES)[number];

export interface GoldItem {
  id: string;
  category: Category;
  /** The item in one line, as good notes would write it. */
  text: string;
  /** Commitments: who took it on (null: nobody in particular, "the group"). */
  owner?: string | null;
  /** Commitments and dates: the deadline or the date, as said ("fredag", "15 jan"). */
  due?: string | null;
  /** Commitments: work an AI could begin (research, summary, first draft, comparison). */
  claude_can_start?: boolean;
  /** Meeting time it was said (ms), for the review sheet. */
  atMs?: number;
  /** The words it rests on, short (review sheet only; never sent to the judge). */
  quote?: string;
}

export interface Gold {
  /** The transcript's name (file stem). */
  meeting: string;
  source: "ami" | "private" | "fixture";
  status: GoldStatus;
  /** The recording user (the owner whose tasks are "mine"); null: nobody's (AMI has no recorder). */
  me: string | null;
  notes?: string;
  items: GoldItem[];
}

const str = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0;

/** Problems with a gold file (empty: valid). */
export function checkGold(g: unknown): string[] {
  const out: string[] = [];
  if (!g || typeof g !== "object") return ["not an object"];
  const o = g as Partial<Gold>;
  if (!str(o.meeting)) out.push("meeting missing");
  if (!["ami", "private", "fixture"].includes(o.source as string)) out.push(`source ${JSON.stringify(o.source)} unknown`);
  if (!STATUSES.includes(o.status as GoldStatus)) out.push(`status ${JSON.stringify(o.status)} unknown`);
  if (o.me !== null && o.me !== undefined && !str(o.me)) out.push("me must be a name or null");
  if (!Array.isArray(o.items)) return [...out, "items missing"];
  const ids = new Set<string>();
  o.items.forEach((it, i) => {
    const at = `item ${i + 1}`;
    if (!str(it?.id)) out.push(`${at}: id missing`);
    else if (ids.has(it.id)) out.push(`${at}: duplicate id ${it.id}`);
    else ids.add(it.id);
    if (!CATEGORIES.includes(it?.category)) out.push(`${at}: category ${JSON.stringify(it?.category)} unknown`);
    if (!str(it?.text)) out.push(`${at}: text missing`);
    if (it?.claude_can_start !== undefined && typeof it.claude_can_start !== "boolean") out.push(`${at}: claude_can_start must be a boolean`);
    if (it?.claude_can_start && !isCommitment(it.category)) out.push(`${at}: claude_can_start only on commitments`);
    if (it?.category === "my_commitment" && o.me === null) out.push(`${at}: my_commitment without a recorder (me: null)`);
  });
  return out;
}

export function parseGold(json: string): Gold {
  const g = JSON.parse(json) as Gold;
  const problems = checkGold(g);
  if (problems.length) throw new Error(`invalid gold ${g?.meeting ?? ""}: ${problems.join("; ")}`);
  return g;
}

/** A trusted gold: reviewed, or AMI's coarse one. A draft is scored, but flagged in every table. */
export const isDraft = (g: Pick<Gold, "status">) => g.status === "draft – unreviewed";

// ---------------------------------------------------------------------------------------------
// The review sheet's export: per meeting, every drafted label kept, fixed or dropped, plus labels
// the person added. Applying it gives a reviewed gold.

export interface ReviewItem {
  id: string;
  keep: boolean;
  category: Category;
  text: string;
  owner?: string | null;
  due?: string | null;
  claude_can_start?: boolean;
}

export interface ReviewExport {
  meeting: string;
  /** Every label of the meeting was looked at (the sheet's "Klar" box). */
  done: boolean;
  items: ReviewItem[];
}

/** The draft with the review applied; status `reviewed` only when the person marked the meeting done. */
export function applyReview(draft: Gold, review: ReviewExport): Gold {
  if (review.meeting !== draft.meeting) throw new Error(`review is for ${review.meeting}, not ${draft.meeting}`);
  const byId = new Map(draft.items.map((i) => [i.id, i]));
  const items: GoldItem[] = [];
  for (const r of review.items) {
    if (!r.keep || !r.text.trim()) continue;
    const base = byId.get(r.id);
    const owner = r.owner?.trim() ? r.owner.trim() : null;
    const due = r.due?.trim() ? r.due.trim() : null;
    const commitment = isCommitment(r.category);
    items.push({
      ...(base ?? {}),
      id: r.id,
      category: r.category,
      text: r.text.trim(),
      ...(commitment ? { owner } : {}),
      ...(commitment || r.category === "date" ? { due } : {}),
      ...(commitment ? { claude_can_start: r.claude_can_start === true } : {}),
    });
    if (!commitment) {
      const last = items[items.length - 1];
      delete last.owner;
      delete last.claude_can_start;
      if (r.category !== "date") delete last.due;
    }
  }
  const gold: Gold = { ...draft, items, status: review.done ? "reviewed" : draft.status };
  const problems = checkGold(gold);
  if (problems.length) throw new Error(`review of ${draft.meeting}: ${problems.join("; ")}`);
  return gold;
}
