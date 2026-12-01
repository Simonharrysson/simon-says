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
  /** "Gjort ✓" in the app (0085): the day (YYYY-MM-DD) the user marked it done. Briefs only. */
  marked?: string | null;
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
  /** 0085: the calendar invite it was (title and guests' names), for the brief only; never stored. */
  calendar?: string | null;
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
// Briefs (0083; only certain claims since 0085): per customer or subject, dated facts from the
// notes, never an inferred status (no "late", "soon", "waiting", "not done").

/** Old briefs (before 0085) also had "rhythm"; still parsed, never shown. */
export const BRIEF_KINDS = ["promise", "plan", "money", "deadline", "parked", "decision"] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];

/** Where a line comes from: an imported protocol or a Simon Says meeting, and its date. */
export interface BriefSource {
  id: string;
  date: string;
  source: "import" | "simonsays";
}

export interface BriefLine {
  kind: BriefKind;
  /** One short sentence stating what the notes say, ≤ 110 characters; the app shows the source date before it. */
  text: string;
  source: BriefSource;
  /** The history item it states (itemKey: a hash of its text), when known: "Gjort ✓" marks it. */
  item?: string | null;
}

export interface Brief {
  subject: string;
  /** 2–4 words on who they are or what it is; null when the notes do not say. */
  description: string | null;
  /** 1–3 short sentences, one idea each: the relationship and what the notes say. */
  brief: string;
  /** ONE line for the card: the most useful dated fact (an open promise first). */
  next: BriefLine | null;
  /** Up to 3 more lines, for the detail. */
  watch: BriefLine[];
  /** Ids of the meetings about this subject (oldest first). */
  meetings: string[];
  /** The customer's own website as the notes name it (a host name), else null. */
  website?: string | null;
  /** The customer record (a `contexts` row, 0085) this subject is, when the org has Kunder. */
  customerId?: string | null;
  /** Before 0085 only (never read). */
  urgency?: string;
}
