import { describe, expect, it } from "vitest";
import { stepCopy, titleCopy, handled, isStepFor, isStepId, markStep, onboardingKind, peopleWord, resumeStep, showCard, stepFromNumber, stepIdsFor, stepNumber, type OnboardingState } from "./steps";

const fresh: OnboardingState = { done: [], skipped: [], completedAt: null, dismissedAt: null };
const NOW = "2026-11-26T12:00:00Z";
const FORENING = { kind: "forening" as const };
const COMPANY = { kind: "foretag" as const };

describe("onboarding steps", () => {
  it("one guide: the förening's steps, after Vad är ni? and around the calendar and AI", () => {
    expect(stepIdsFor()).toEqual(["typ", "namn", "styrelsen", "kalender", "mapp", "format", "protokoll", "roster", "ai"]);
    expect(stepIdsFor({ ...FORENING, preset: "forening" })).toEqual(stepIdsFor());
  });

  it("the preset decides the steps: företag/annat get the tree and no stadgar step", () => {
    for (const preset of ["foretag", "annat"] as const) {
      expect(stepIdsFor({ kind: "forening", preset })).toEqual(["typ", "namn", "styrelsen", "personer", "kalender", "mapp", "roster", "ai"]);
    }
    // A Företag (0050) has no board, stadgar, old meeting notes or voices, whatever it chose.
    expect(stepIdsFor(COMPANY)).toEqual(["typ", "namn", "personer", "kalender", "mapp", "ai"]);
    expect(stepIdsFor({ ...COMPANY, preset: "forening" })).toEqual(stepIdsFor(COMPANY));
    for (const id of ["styrelsen", "format", "protokoll", "roster"]) expect(isStepFor(COMPANY, id)).toBe(false);
    expect(isStepFor(FORENING, "personer")).toBe(false);
    expect(isStepId("kalender")).toBe(true);
    expect(isStepId("okand")).toBe(false);
    expect(onboardingKind("foretag")).toBe("foretag");
    expect(onboardingKind("forening")).toBe("forening");
    // An "annat" org (0072) takes the team path: teamet, no board, stadgar or old meeting notes.
    expect(onboardingKind("annat")).toBe("foretag");
    expect(stepIdsFor({ kind: onboardingKind("annat"), preset: "annat" })).toEqual(["typ", "namn", "personer", "kalender", "mapp", "ai"]);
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
  });

  it("resumes at the first step not handled, on the chosen preset's list", () => {
    expect(resumeStep(fresh)).toBe("typ");
    expect(resumeStep({ done: ["typ", "namn"], skipped: ["styrelsen"] })).toBe("kalender");
    expect(resumeStep({ done: ["typ", "namn", "styrelsen"], skipped: [], preset: "annat" })).toBe("personer");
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
      s = markStep(s, id, id === "roster" ? "skipped" : "done", NOW);
    }
    expect(s.completedAt).toBe(NOW);
    expect(showCard(s)).toBe(false);
    expect(showCard(fresh)).toBe(true);
    expect(showCard({ ...fresh, dismissedAt: NOW })).toBe(false);
    expect(showCard(null)).toBe(false);
  });

  it("a company completes on its own six steps", () => {
    let s = fresh;
    for (const id of stepIdsFor(COMPANY)) {
      expect(s.completedAt).toBeNull();
      s = markStep(s, id, id === "ai" ? "skipped" : "done", NOW, COMPANY);
    }
    expect(s).toMatchObject({ done: ["typ", "namn", "personer", "kalender", "mapp"], skipped: ["ai"], completedAt: NOW });
    expect(handled(s, COMPANY)).toHaveLength(6);
    // The förening list would still have steps to go: progress is counted per org.
    expect(resumeStep(s, FORENING)).toBe("styrelsen");
  });

  it("maps step numbers both ways, per org", () => {
    expect(stepNumber("typ")).toBe(1);
    expect(stepFromNumber("9")).toBe("ai");
    expect(stepFromNumber("0")).toBeNull();
    expect(stepFromNumber("x")).toBeNull();
    expect(stepNumber("kalender", COMPANY)).toBe(4);
    expect(stepFromNumber("6", COMPANY)).toBe("ai");
    expect(stepFromNumber("7", COMPANY)).toBeNull();
  });
});
