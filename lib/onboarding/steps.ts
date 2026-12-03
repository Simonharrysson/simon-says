import { presetFor, presetOfKind, type OrgPreset } from "@/lib/orgs/modules";

// "Kom igång" (todo #5): the onboarding's steps and its progress. Pure; shared by the server
// page, the wizard and the org page's card. ONE guide for every org (0073): the förening's steps
// are the base, and which of them show follows the org's preset (asked once, on the create form;
// an older org may have chosen it in the guide) through presetFor() (lib/orgs/modules.ts) and what
// the org can do (a Företag, 0050, has no board or old meeting notes). The preset changes wording
// and defaults, never the org.
//
// Since the 2026-11-29 walkthrough the guide is short: no step that does nothing. "Vad är ni?"
// (asked on the create form), "Så brukar ni ha möten" (Veckomöte is set when the guide is
// finished), "Röster" (Inställningar only) and "Koppla din AI" (per user: a link on the end screen)
// left the list. Their ids stay known (GUIDE_RETIRED), so rows that hold them stay valid (0073).

/** orgs.kind, as the guide needs it: a Företag (0050) or not. */
export type OnboardingKind = "forening" | "foretag";

/** Every step id the database knows (0073), in guide order. A given org shows a subset (stepIdsFor). */
export const ALL_STEP_IDS = ["typ", "namn", "styrelsen", "personer", "kalender", "mapp", "format", "protokoll", "roster", "ai"] as const;
export type StepId = (typeof ALL_STEP_IDS)[number];

/**
 * Steps no org's guide shows any more (kept as ids: stored progress may name them). "mapp" (where
 * the documents live) left with PR D: every org's protocol lives in Simon Says; Google is only the
 * optional export under Inställningar › Möten.
 */
export const GUIDE_RETIRED: readonly StepId[] = ["typ", "mapp", "format", "roster", "ai"];

/** The förening's steps before 0073 (the database's first check, 0035). */
export const STEP_IDS = ["namn", "styrelsen", "mapp", "format", "protokoll", "roster"] as const;

export interface GuideContext {
  /** What the org said it is (null: not chosen yet, the kind's own preset). */
  preset?: OrgPreset | null;
  kind?: OnboardingKind;
}

/** A Företag and an "annat" org (0072) take the team path (teamet, no board, stadgar or old notes); the rest a förening's. */
export const onboardingKind = (orgKind: string | null | undefined): OnboardingKind => (orgKind === "foretag" || orgKind === "annat" ? "foretag" : "forening");

/** The preset in effect: the chosen one, else the kind's. */
export const presetOf = (ctx: GuideContext = {}): OrgPreset => ctx.preset ?? presetOfKind(ctx.kind);

/** The org's steps, in order. */
export function stepIdsFor(ctx: GuideContext = {}): StepId[] {
  const kind = ctx.kind ?? "forening";
  const company = kind === "foretag";
  const modules = presetFor(presetOf(ctx));
  return ALL_STEP_IDS.filter((id) => {
    if (GUIDE_RETIRED.includes(id)) return false;
    switch (id) {
      // The board list: a förening's people (a Företag has its tree instead).
      case "styrelsen":
        return !company;
      // Who reports to whom: on by default for företag/annat; always a Företag's people.
      case "personer":
        return company || modules.tree;
      // The old meeting notes: the förening preset, and never in a Företag (0050).
      case "protokoll":
        return !company && modules.stadgar;
      default:
        return true;
    }
  });
}

/** Wording: "styrelsen" for a förening, "teamet" for everyone else. */
export const peopleWord = (ctx: GuideContext = {}): "styrelsen" | "teamet" => (presetOf(ctx) === "forening" ? "styrelsen" : "teamet");

/** Any known step id: what the database may hold. */
export const isStepId = (v: unknown): v is StepId => typeof v === "string" && (ALL_STEP_IDS as readonly string[]).includes(v);

/** A step of this org's list: what an admin may mark. */
export const isStepFor = (ctx: GuideContext, v: unknown): v is StepId => typeof v === "string" && (stepIdsFor(ctx) as string[]).includes(v);

export interface OnboardingState {
  done: StepId[];
  skipped: StepId[];
  completedAt: string | null;
  dismissedAt: string | null;
  /** "Vad är ni?" (0073); null until chosen. */
  preset?: OrgPreset | null;
}

const ctxOf = (s: Pick<OnboardingState, "preset">, ctx: GuideContext): GuideContext => ({ preset: ctx.preset ?? s.preset ?? null, kind: ctx.kind });

/** Steps the admin has passed (done or skipped), in step order. */
export function handled(s: Pick<OnboardingState, "done" | "skipped" | "preset">, ctx: GuideContext = {}): StepId[] {
  return stepIdsFor(ctxOf(s, ctx)).filter((id) => s.done.includes(id) || s.skipped.includes(id));
}

/** The step to resume at: the first one not handled (null when every step is). */
export function resumeStep(s: Pick<OnboardingState, "done" | "skipped" | "preset">, ctx: GuideContext = {}): StepId | null {
  return stepIdsFor(ctxOf(s, ctx)).find((id) => !s.done.includes(id) && !s.skipped.includes(id)) ?? null;
}

/** 1-based step number for the URL (`?steg=2`), and back. Out of range → null. */
export const stepNumber = (id: StepId, ctx: GuideContext = {}) => stepIdsFor(ctx).indexOf(id) + 1;
export function stepFromNumber(n: unknown, ctx: GuideContext = {}): StepId | null {
  const ids = stepIdsFor(ctx);
  const i = Number(n);
  return Number.isInteger(i) && i >= 1 && i <= ids.length ? ids[i - 1] : null;
}

/**
 * The state after completing (`done`) or skipping a step. Done wins over an earlier skip. Steps
 * of another preset's list are kept (choosing again brings them back as they were); completion
 * counts this org's list only.
 */
export function markStep(s: OnboardingState, id: StepId, how: "done" | "skipped", now: string, ctx: GuideContext = {}): OnboardingState {
  const done = how === "done" ? uniq([...s.done, id]) : s.done;
  const skipped = how === "done" ? s.skipped.filter((x) => x !== id) : s.done.includes(id) ? s.skipped : uniq([...s.skipped, id]);
  const next = { ...s, done: order(done), skipped: order(skipped) };
  return { ...next, completedAt: s.completedAt ?? (resumeStep(next, ctx) === null ? now : null) };
}

/**
 * "Klar" on the guide's end: the guide is finished, whatever was left (it stays reachable from
 * Inställningar). Steps not handled are not marked; only completedAt is set (kept when set).
 */
export function finishGuide(s: OnboardingState, now: string): OnboardingState {
  return { ...s, completedAt: s.completedAt ?? now };
}

/**
 * The "Kom igång" card shows until the guide is finished (Klar), every step of this org's list is
 * handled (also a list that got shorter since), or an admin hides it.
 */
export const showCard = (s: OnboardingState | null, ctx: GuideContext = {}): boolean =>
  s !== null && !s.completedAt && !s.dismissedAt && resumeStep(s, ctx) !== null;

/** What the guide can see when a step's Fortsätt is pressed: is its thing actually done? */
export interface StepFacts {
  /** The admin's Google Calendar is connected. */
  calendarConnected?: boolean;
  /** People on the board list (a förening) or in the tree (a Företag), the admin's own name not counted. */
  people?: number;
  /** Old meeting notes read in (0032). */
  history?: number;
}

/**
 * Done only when the step's thing is done; otherwise skipped ("hoppades över"). Namn always holds
 * a real choice (the name is there), so Fortsätt on it is done. Unknown facts count as not done.
 */
export function stepOutcome(step: StepId, facts: StepFacts): "done" | "skipped" {
  switch (step) {
    case "kalender":
      return facts.calendarConnected ? "done" : "skipped";
    case "styrelsen":
    case "personer":
      return (facts.people ?? 0) > 0 ? "done" : "skipped";
    case "protokoll":
      return (facts.history ?? 0) > 0 ? "done" : "skipped";
    case "namn":
      return "done";
    default:
      // A retired step (Koppla din AI, Röster, …) does nothing in the guide any more.
      return "skipped";
  }
}

const uniq = <T,>(xs: T[]) => [...new Set(xs)];
const order = (xs: StepId[]) => ALL_STEP_IDS.filter((id) => xs.includes(id));

/** A step's copy in the catalog's `steps.<id>`: its own, or the "teamet" wording where it names the board. */
export type StepCopyId = StepId | "teamet" | "mappTeam" | "namnTeam";
/** A screen's heading in `titles.<id>` (the steps', and Klart's). */
export type TitleCopyId = StepCopyId | "klart" | "klartForetag" | "kalenderForetag";

export function stepCopy(id: StepId, ctx: GuideContext = {}): StepCopyId {
  if (peopleWord(ctx) !== "teamet") return id;
  return id === "styrelsen" ? "teamet" : id === "mapp" ? "mappTeam" : id === "namn" ? "namnTeam" : id;
}
export function titleCopy(id: StepId | "klart", ctx: GuideContext = {}): TitleCopyId {
  // A Företag starts meetings (no Förbered möte, 0050); everyone else prepares the first one.
  if (id === "klart") return ctx.kind === "foretag" ? "klartForetag" : "klart";
  // A Företag's calendar is each person's own ("dina möten"); its guests become customers.
  if (id === "kalender" && ctx.kind === "foretag") return "kalenderForetag";
  return stepCopy(id, ctx);
}
