// Meeting history (imported notes + Simon Says' own meetings) → goals and briefs. Shared types, pure.
//
// One imported protocol is reduced to short structured items (never the Doc text): agenda topics,
// decisions, tasks (owner as a role, done or not) and "reports" (one-line status notes: how far
// something has come, that it was reached, paused or given up). Reports carry the signal that a
// goal was achieved or dropped when no formal decision says so.

export type HistoryKind = "topic" | "decision" | "task" | "report";

export interface HistoryItem {
  kind: HistoryKind;
  text: string;
  /** Agenda item the line sits under (decision, task, report), when known. */
  topic: string | null;
  /** Task owner as written: a name, a role ("Kassör") or a side ("kunden"). Rows imported before
   * names were kept hold a role or null. */
  owner: string | null;
  /** Task done? null when the protocol does not say. */
  done: boolean | null;
}

/** One meeting in the chronological history the digest reads. */
export interface HistoryMeeting {
  /** YYYY-MM-DD. */
  date: string;
  source: "import" | "simonsays";
  items: HistoryItem[];
  /** The imported protocol's id, or the Simon Says meeting's id (briefs link back to it). */
  id?: string;
  /** The counterpart or main subject: an imported protocol's, or the customer of an own meeting. */
  subject?: string | null;
  /** An own meeting's short title (0048). */
  title?: string | null;
}

export const GOAL_STATUSES = ["current", "achieved", "dropped", "stale"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export interface DigestEvidence {
  date: string;
  text: string;
}

/** One goal as the digest proposes it (after the code-side checks in digest-input.ts). */
export interface DigestGoal {
  title: string;
  status: GoalStatus;
  why: string;
  /** Names the goal had earlier (renamed goals), newest last. */
  earlierNames: string[];
  firstMentioned: string;
  lastMentioned: string;
  evidence: DigestEvidence[];
}

// ---------------------------------------------------------------------------------------------
// Briefs (0082): per customer or subject, what a well-informed colleague tells you before you meet.

export const BRIEF_KINDS = ["promise", "rhythm", "plan", "money", "deadline", "parked", "decision"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];

export const BRIEF_URGENCIES = ["overdue", "soon", "later", "quiet"] as const;
export type BriefUrgency = (typeof BRIEF_URGENCIES)[number];

/** Where a line comes from: an imported protocol or a Simon Says meeting, and its date. */
export interface BriefSource {
  id: string;
  date: string;
  source: "import" | "simonsays";
}

export interface BriefLine {
  kind: BriefKind;
  /** One short sentence, ≤ 110 characters. */
  text: string;
  source: BriefSource;
}

export interface Brief {
  subject: string;
  /** 3–6 words on who they are or what it is; null when the notes do not say. */
  description: string | null;
  /** 2–3 sentences, ≤ 60 words: the relationship, what matters, where it stands. */
  brief: string;
  urgency: BriefUrgency;
  /** ONE concrete next step that is true now. */
  next: BriefLine | null;
  /** "Att hålla koll på": up to 3 more lines, ranked. */
  watch: BriefLine[];
  /** Ids of the meetings about this subject (newest last): "Visa mer" lists them. */
  meetings: string[];
}
