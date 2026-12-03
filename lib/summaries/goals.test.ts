import { describe, expect, it } from "vitest";
import { explicitGoals, MAX_GOAL_SUGGESTIONS_PER_MEETING, saysGoal } from "./goals";

// Goal suggestions (0095): only what someone explicitly called a goal, said word for word in the
// transcript. Fictional lines only.
const lines = [
  "[00:01:10] Anna Berg: Vårt mål är att ha sextio medlemmar till mars.",
  "[00:03:05] Erik Lund: Vi bestämmer att budgeten antas med buffert.",
  "[00:05:40] Sara Holm: Det här är ett mål för hela året: en egen lokal.",
  "[00:07:00] Erik Lund: Vi behöver nå ut till målgruppen bättre.",
  "[00:08:10] Anna Berg: Our goal is to run two hackathons next spring.",
];

describe("explicitGoals", () => {
  it("keeps a goal whose words were said, with the goal word in them", () => {
    expect(
      explicitGoals(
        [
          { title: "Sextio medlemmar till mars", said: "Vårt mål är att ha sextio medlemmar till mars." },
          { title: "En egen lokal", said: "Det här är ett mål för hela året" },
          { title: "Two hackathons next spring", said: "our goal is to run two hackathons" },
        ],
        lines,
      ),
    ).toEqual(["Sextio medlemmar till mars", "En egen lokal", "Two hackathons next spring"]);
  });

  it("drops a decision, task or wish dressed up as a goal: no goal word in what was said", () => {
    expect(explicitGoals([{ title: "Budgeten med buffert", said: "Vi bestämmer att budgeten antas med buffert." }], lines)).toEqual([]);
  });

  it("drops 'målgrupp' and other words that only start with mål", () => {
    expect(explicitGoals([{ title: "Nå målgruppen", said: "Vi behöver nå ut till målgruppen bättre." }], lines)).toEqual([]);
    expect(saysGoal("målgruppen")).toBe(false);
    expect(saysGoal("måltid och målvakt")).toBe(false);
    expect(saysGoal("Målet är klart")).toBe(true);
    expect(saysGoal("Our GOALS")).toBe(true);
  });

  it("drops a quote that is not in the transcript (the model made it up or reworded it)", () => {
    expect(explicitGoals([{ title: "Hundra medlemmar", said: "Vårt mål är att ha hundra medlemmar." }], lines)).toEqual([]);
    expect(explicitGoals([{ title: "Sextio medlemmar", said: "Målet: sextio medlemmar" }], lines)).toEqual([]);
  });

  it("matches across case, punctuation and spacing, but needs a few words", () => {
    expect(explicitGoals([{ title: "Sextio medlemmar", said: "vårt MÅL är att ha   sextio medlemmar" }], lines)).toEqual(["Sextio medlemmar"]);
    expect(explicitGoals([{ title: "Något", said: "mål" }], ["[00:00:01] A: mål"])).toEqual([]);
  });

  it("dedupes on the title and stops at the cap", () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ title: i < 2 ? "Samma mål" : `Mål ${i}`, said: "Vårt mål är att ha sextio medlemmar" }));
    const out = explicitGoals(many, lines);
    expect(out[0]).toBe("Samma mål");
    expect(new Set(out).size).toBe(out.length);
    expect(out).toHaveLength(MAX_GOAL_SUGGESTIONS_PER_MEETING);
  });

  it("no candidates or no transcript: none", () => {
    expect(explicitGoals([], lines)).toEqual([]);
    expect(explicitGoals([{ title: "Sextio medlemmar", said: "Vårt mål är att ha sextio medlemmar" }], [])).toEqual([]);
  });
});
