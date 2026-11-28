// "Kom igång" (todo #5): the onboarding's steps and its progress. Pure; shared by the server
// page, the wizard and the org page's card. One wizard, one step list per kind of org: a förening
// (0035) and a Företag (0071). Every function takes the kind and defaults to the förening.

export type OnboardingKind = "forening" | "foretag";

/** A förening's six steps (0035). */
export const STEP_IDS = ["namn", "styrelsen", "mapp", "format", "protokoll", "roster"] as const;
/** A Företag's five (0071): no board, stadgar or old minutes; people, calendar and AI instead. */
export const FORETAG_STEP_IDS = ["namn", "personer", "kalender", "mapp", "ai"] as const;

export type ForeningStepId = (typeof STEP_IDS)[number];
export type ForetagStepId = (typeof FORETAG_STEP_IDS)[number];
export type StepId = ForeningStepId | ForetagStepId;

/** Every id the database accepts (0071's check). */
export const ALL_STEP_IDS: readonly StepId[] = [...new Set<StepId>([...STEP_IDS, ...FORETAG_STEP_IDS])];

export const stepIdsFor = (kind: OnboardingKind = "forening"): readonly StepId[] => (kind === "foretag" ? FORETAG_STEP_IDS : STEP_IDS);

/** The kind of an org row's `kind` ("foretag" → foretag, everything else → förening). */
export const onboardingKind = (orgKind: string | null | undefined): OnboardingKind => (orgKind === "foretag" ? "foretag" : "forening");

export const STEPS: { id: ForeningStepId; title: string; short: string }[] = [
  { id: "namn", title: "Namn och logga", short: "Logga" },
  { id: "styrelsen", title: "Styrelsen", short: "Styrelsen" },
  { id: "mapp", title: "Mötesmapp", short: "Mötesmapp" },
  { id: "format", title: "Så brukar ni ha möten", short: "Möten" },
  { id: "protokoll", title: "Era tidigare möten", short: "Tidigare möten" },
  { id: "roster", title: "Röster", short: "Röster" },
];

/** Any known step id (either kind): what the database may hold. */
export const isStepId = (v: unknown): v is StepId => typeof v === "string" && (ALL_STEP_IDS as readonly string[]).includes(v);

/** A step of this kind's list: what an admin may mark. */
export const isStepFor = (kind: OnboardingKind, v: unknown): v is StepId => typeof v === "string" && (stepIdsFor(kind) as readonly string[]).includes(v);

export interface OnboardingState {
  done: StepId[];
  skipped: StepId[];
  completedAt: string | null;
  dismissedAt: string | null;
}

/** Steps the admin has passed (done or skipped), in step order. */
export function handled(s: Pick<OnboardingState, "done" | "skipped">, kind: OnboardingKind = "forening"): StepId[] {
  return stepIdsFor(kind).filter((id) => s.done.includes(id) || s.skipped.includes(id));
}

/** The step to resume at: the first one not handled (null when every step is). */
export function resumeStep(s: Pick<OnboardingState, "done" | "skipped">, kind: OnboardingKind = "forening"): StepId | null {
  return stepIdsFor(kind).find((id) => !s.done.includes(id) && !s.skipped.includes(id)) ?? null;
}

/** 1-based step number for the URL (`?steg=2`), and back. Out of range → null. */
export const stepNumber = (id: StepId, kind: OnboardingKind = "forening") => stepIdsFor(kind).indexOf(id) + 1;
export function stepFromNumber(n: unknown, kind: OnboardingKind = "forening"): StepId | null {
  const ids = stepIdsFor(kind);
  const i = Number(n);
  return Number.isInteger(i) && i >= 1 && i <= ids.length ? ids[i - 1] : null;
}

/** The state after completing (`done`) or skipping a step. Done wins over an earlier skip. */
export function markStep(s: OnboardingState, id: StepId, how: "done" | "skipped", now: string, kind: OnboardingKind = "forening"): OnboardingState {
  const done = how === "done" ? uniq([...s.done, id]) : s.done;
  const skipped = how === "done" ? s.skipped.filter((x) => x !== id) : s.done.includes(id) ? s.skipped : uniq([...s.skipped, id]);
  const next = { ...s, done: order(done, kind), skipped: order(skipped, kind) };
  return { ...next, completedAt: s.completedAt ?? (resumeStep(next, kind) === null ? now : null) };
}

/** The "Kom igång" card shows until every step is handled or an admin hides it. */
export const showCard = (s: OnboardingState | null): s is OnboardingState => s !== null && !s.completedAt && !s.dismissedAt;

const uniq = <T,>(xs: T[]) => [...new Set(xs)];
// This kind's ids only, in its order (an id of the other list never sticks).
const order = (xs: StepId[], kind: OnboardingKind) => stepIdsFor(kind).filter((id) => xs.includes(id));

/** A step's copy in the onboarding catalog: `steps.<id>` (förening) or `foretag.steps.<id>` (Företag). */
export const stepCopyKey = (id: StepId, kind: OnboardingKind = "forening") => (kind === "foretag" ? `foretag.steps.${id}` : `steps.${id}`);
