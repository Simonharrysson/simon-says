import { describe, expect, it } from "vitest";
import { FORETAG_STEP_IDS, handled, isStepFor, isStepId, markStep, onboardingKind, resumeStep, showCard, stepFromNumber, stepIdsFor, stepNumber, STEP_IDS, type OnboardingState } from "./steps";

const fresh: OnboardingState = { done: [], skipped: [], completedAt: null, dismissedAt: null };
const NOW = "2026-11-26T12:00:00Z";

describe("onboarding steps", () => {
  it("resumes at the first step not handled", () => {
    expect(resumeStep(fresh)).toBe("namn");
    expect(resumeStep({ done: ["namn", "mapp"], skipped: ["styrelsen"] })).toBe("format");
    expect(resumeStep({ done: [...STEP_IDS], skipped: [] })).toBeNull();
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

  it("completes when the last step is handled, and the card hides", () => {
    let s = fresh;
    for (const id of STEP_IDS) {
      expect(s.completedAt).toBeNull();
      s = markStep(s, id, id === "roster" ? "skipped" : "done", NOW);
    }
    expect(s.completedAt).toBe(NOW);
    expect(showCard(s)).toBe(false);
    expect(showCard(fresh)).toBe(true);
    expect(showCard({ ...fresh, dismissedAt: NOW })).toBe(false);
    expect(showCard(null)).toBe(false);
  });

  it("maps step numbers both ways", () => {
    expect(stepNumber("namn")).toBe(1);
    expect(stepFromNumber("6")).toBe("roster");
    expect(stepFromNumber("0")).toBeNull();
    expect(stepFromNumber("x")).toBeNull();
  });

  it("has its own step list per kind; the förening's is unchanged", () => {
    expect(stepIdsFor()).toEqual(["namn", "styrelsen", "mapp", "format", "protokoll", "roster"]);
    expect(stepIdsFor("forening")).toBe(STEP_IDS);
    expect(stepIdsFor("foretag")).toEqual(["namn", "personer", "kalender", "mapp", "ai"]);
    // No förening-only step (board, stadgar/format, old minutes, voices) for a company.
    for (const id of ["styrelsen", "format", "protokoll", "roster"]) expect(isStepFor("foretag", id)).toBe(false);
    for (const id of ["personer", "kalender", "ai"]) expect(isStepFor("forening", id)).toBe(false);
    expect(isStepId("kalender")).toBe(true);
    expect(isStepId("okand")).toBe(false);
    expect(onboardingKind("foretag")).toBe("foretag");
    expect(onboardingKind("forening")).toBe("forening");
    expect(onboardingKind(undefined)).toBe("forening");
  });

  it("a company resumes, numbers and completes on its own list", () => {
    expect(resumeStep(fresh, "foretag")).toBe("namn");
    expect(resumeStep({ done: ["namn"], skipped: ["personer"] }, "foretag")).toBe("kalender");
    expect(stepNumber("kalender", "foretag")).toBe(3);
    expect(stepNumber("mapp", "foretag")).toBe(4);
    expect(stepFromNumber("5", "foretag")).toBe("ai");
    expect(stepFromNumber("6", "foretag")).toBeNull();
    let s = fresh;
    for (const id of FORETAG_STEP_IDS) {
      expect(s.completedAt).toBeNull();
      s = markStep(s, id, id === "ai" ? "skipped" : "done", NOW, "foretag");
    }
    expect(s).toMatchObject({ done: ["namn", "personer", "kalender", "mapp"], skipped: ["ai"], completedAt: NOW });
    expect(handled(s, "foretag")).toHaveLength(5);
    // The förening list would still have steps to go: progress is counted per kind.
    expect(resumeStep(s, "forening")).toBe("styrelsen");
  });
});
