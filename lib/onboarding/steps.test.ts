import { describe, expect, it } from "vitest";
import {
  finishGuide,
  GUIDE_RETIRED,
  handled,
  isStepFor,
  isStepId,
  markStep,
  onboardingKind,
  peopleWord,
  resumeStep,
  showCard,
  stepCopy,
  stepFromNumber,
  stepIdsFor,
  stepNumber,
  stepOutcome,
  titleCopy,
  type OnboardingState,
} from "./steps";

const fresh: OnboardingState = { done: [], skipped: [], completedAt: null, dismissedAt: null };
const NOW = "2026-11-26T12:00:00Z";
const FORENING = { kind: "forening" as const };
const COMPANY = { kind: "foretag" as const };

describe("onboarding steps", () => {
  it("one short guide (walkthrough 2026-11-29): five förening steps, no step that does nothing", () => {
    expect(stepIdsFor()).toEqual(["namn", "styrelsen", "kalender", "mapp", "protokoll"]);
    expect(stepIdsFor({ ...FORENING, preset: "forening" })).toEqual(stepIdsFor());
    // Asked on the create form, set at Klar, in Inställningar, per user: never a guide step.
    for (const ctx of [FORENING, COMPANY, { kind: "forening" as const, preset: "annat" as const }]) {
      for (const id of GUIDE_RETIRED) expect(isStepFor(ctx, id)).toBe(false);
    }
    expect(GUIDE_RETIRED).toEqual(["typ", "format", "roster", "ai"]);
    // Their ids stay known: stored progress may name them (0073's check).
    for (const id of GUIDE_RETIRED) expect(isStepId(id)).toBe(true);
  });

  it("the preset decides the steps: företag/annat get the tree and no old meeting notes step", () => {
    for (const preset of ["foretag", "annat"] as const) {
      expect(stepIdsFor({ kind: "forening", preset })).toEqual(["namn", "styrelsen", "personer", "kalender", "mapp"]);
    }
    // A Företag (0050) has no board or old meeting notes, whatever it chose.
    expect(stepIdsFor(COMPANY)).toEqual(["namn", "personer", "kalender", "mapp"]);
    expect(stepIdsFor({ ...COMPANY, preset: "forening" })).toEqual(stepIdsFor(COMPANY));
    for (const id of ["styrelsen", "format", "protokoll", "roster"]) expect(isStepFor(COMPANY, id)).toBe(false);
    expect(isStepFor(FORENING, "personer")).toBe(false);
    expect(isStepId("kalender")).toBe(true);
    expect(isStepId("okand")).toBe(false);
    expect(onboardingKind("foretag")).toBe("foretag");
    expect(onboardingKind("forening")).toBe("forening");
    // An "annat" org (0072) takes the team path: teamet, no board, stadgar or old meeting notes.
    expect(onboardingKind("annat")).toBe("foretag");
    expect(stepIdsFor({ kind: onboardingKind("annat"), preset: "annat" })).toEqual(["namn", "personer", "kalender", "mapp"]);
    expect(peopleWord({ kind: onboardingKind("annat"), preset: "annat" })).toBe("teamet");
  });

  it("wording follows the preset: styrelsen for a förening, teamet otherwise", () => {
    expect(peopleWord()).toBe("styrelsen");
    expect(peopleWord({ preset: "annat" })).toBe("teamet");
    expect(peopleWord(COMPANY)).toBe("teamet");
    expect(peopleWord({ ...COMPANY, preset: "forening" })).toBe("styrelsen");
    expect(stepCopy("styrelsen", { preset: "annat" })).toBe("teamet");
    expect(stepCopy("mapp", { preset: "foretag" })).toBe("mappTeam");
    expect(stepCopy("styrelsen")).toBe("styrelsen");
    expect(stepCopy("kalender", { preset: "annat" })).toBe("kalender");
    expect(stepCopy("namn", COMPANY)).toBe("namnTeam");
    expect(titleCopy("klart", COMPANY)).toBe("klartForetag");
    expect(titleCopy("klart", { preset: "annat" })).toBe("klart");
    // A Företag's calendar is each person's own: "dina möten".
    expect(titleCopy("kalender", COMPANY)).toBe("kalenderForetag");
    expect(titleCopy("kalender", { preset: "annat" })).toBe("kalender");
  });

  it("resumes at the first step not handled, on the chosen preset's list", () => {
    expect(resumeStep(fresh)).toBe("namn");
    expect(resumeStep({ done: ["typ", "namn"], skipped: ["styrelsen"] })).toBe("kalender");
    expect(resumeStep({ done: ["typ", "namn", "styrelsen"], skipped: [], preset: "annat" })).toBe("personer");
    // A retired step left unhandled never holds the guide open.
    expect(resumeStep({ done: ["namn", "styrelsen", "kalender", "mapp", "protokoll"], skipped: [] })).toBeNull();
    expect(resumeStep({ done: [...stepIdsFor()], skipped: [] })).toBeNull();
  });

  it("marks steps in order; done wins over an earlier skip; a skip never undoes done", () => {
    let s = markStep(fresh, "mapp", "skipped", NOW);
    s = markStep(s, "namn", "done", NOW);
    expect(s).toMatchObject({ done: ["namn"], skipped: ["mapp"] });
    s = markStep(s, "mapp", "done", NOW);
    expect(s).toMatchObject({ done: ["namn", "mapp"], skipped: [] });
    s = markStep(s, "mapp", "skipped", NOW);
    expect(s).toMatchObject({ done: ["namn", "mapp"], skipped: [] });
    expect(handled(s)).toEqual(["namn", "mapp"]);
  });

  it("completes when the org's last step is handled, and the card hides", () => {
    let s = fresh;
    for (const id of stepIdsFor()) {
      expect(s.completedAt).toBeNull();
      s = markStep(s, id, id === "kalender" ? "skipped" : "done", NOW);
    }
    expect(s.completedAt).toBe(NOW);
    expect(showCard(s)).toBe(false);
    expect(showCard(fresh)).toBe(true);
    expect(showCard({ ...fresh, dismissedAt: NOW })).toBe(false);
    expect(showCard(null)).toBe(false);
  });

  it("a company completes on its own four steps", () => {
    let s = fresh;
    for (const id of stepIdsFor(COMPANY)) {
      expect(s.completedAt).toBeNull();
      s = markStep(s, id, id === "kalender" ? "skipped" : "done", NOW, COMPANY);
    }
    expect(s).toMatchObject({ done: ["namn", "personer", "mapp"], skipped: ["kalender"], completedAt: NOW });
    expect(handled(s, COMPANY)).toHaveLength(4);
    // The förening list would still have steps to go: progress is counted per org.
    expect(resumeStep(s, FORENING)).toBe("styrelsen");
  });

  it("maps step numbers both ways, per org", () => {
    expect(stepNumber("namn")).toBe(1);
    expect(stepFromNumber("5")).toBe("protokoll");
    expect(stepFromNumber("6")).toBeNull();
    expect(stepFromNumber("0")).toBeNull();
    expect(stepFromNumber("x")).toBeNull();
    expect(stepNumber("kalender", COMPANY)).toBe(3);
    expect(stepFromNumber("4", COMPANY)).toBe("mapp");
    expect(stepFromNumber("5", COMPANY)).toBeNull();
  });

  // Bug 2 (walkthrough 2026-11-29): Klar on "Koppla din AI" marked it klart with nothing connected.
  it("a step is klart only when its thing is done; otherwise hoppades över", () => {
    expect(stepOutcome("kalender", { calendarConnected: false })).toBe("skipped");
    expect(stepOutcome("kalender", {})).toBe("skipped");
    expect(stepOutcome("kalender", { calendarConnected: true })).toBe("done");
    expect(stepOutcome("styrelsen", { people: 0 })).toBe("skipped");
    expect(stepOutcome("styrelsen", { people: 2 })).toBe("done");
    expect(stepOutcome("personer", { people: 0 })).toBe("skipped");
    expect(stepOutcome("protokoll", { history: 0 })).toBe("skipped");
    expect(stepOutcome("protokoll", { history: 3 })).toBe("done");
    // The name is there and automatic documents are a place: a real choice either way.
    expect(stepOutcome("namn", {})).toBe("done");
    expect(stepOutcome("mapp", {})).toBe("done");
    // Retired steps (Koppla din AI, Röster, …) never count as done.
    for (const id of GUIDE_RETIRED) expect(stepOutcome(id, { calendarConnected: true, people: 5, history: 5 })).toBe("skipped");
  });

  // Bug 3 (walkthrough 2026-11-29): "Fortsätt konfigurera (7 av 9)" right after "Nu är ni redo".
  it("Klar finishes the guide with steps left, and the card goes away", () => {
    let s = markStep(fresh, "namn", "done", NOW);
    s = markStep(s, "styrelsen", "skipped", NOW);
    expect(showCard(s)).toBe(true);
    const finished = finishGuide(s, NOW);
    expect(finished).toMatchObject({ done: ["namn"], skipped: ["styrelsen"], completedAt: NOW });
    expect(showCard(finished)).toBe(false);
    // Finishing again keeps the first time.
    expect(finishGuide(finished, "2026-12-01T00:00:00Z").completedAt).toBe(NOW);
  });

  it("an org whose remaining steps are all handled shows no card, even without completedAt (the list got shorter)", () => {
    const old: OnboardingState = { done: ["typ", "namn", "styrelsen", "kalender", "mapp", "format"], skipped: ["protokoll"], completedAt: null, dismissedAt: null };
    expect(showCard(old)).toBe(false);
    expect(showCard({ ...old, skipped: [] })).toBe(true);
    expect(showCard({ done: ["typ", "namn", "personer", "mapp"], skipped: ["kalender", "ai"], completedAt: null, dismissedAt: null }, COMPANY)).toBe(false);
  });
});

