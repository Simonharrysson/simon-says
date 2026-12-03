import { describe, expect, it } from "vitest";
import { explicitGoals, grounded, MAX_GOAL_SUGGESTIONS_PER_MEETING, saysGoal } from "./goals";

// Goal suggestions (0095): only what someone explicitly called a goal, said word for word in the
// transcript, with a title grounded in what was said. Fictional lines only.
const lines = [
  "[00:01:10] Anna Berg: Vårt mål är att ha sextio medlemmar till mars.",
  "[00:03:05] Erik Lund: Vi bestämmer att budgeten antas med buffert.",
  "[00:05:40] Sara Holm: Det här är ett mål för hela året: en egen lokal.",
  "[00:07:00] Erik Lund: Vi behöver nå ut till målgruppen bättre.",
  "[00:08:10] Anna Berg: Our goal is to run two hackathons next spring.",
  "[00:09:00] Erik Lund: Huvudmålet är en ny hemsida före sommaren.",
];
const quote = (title: string, said: string) => ({ title, quote: said });

describe("explicitGoals", () => {
  it("keeps a goal whose words were said as a goal statement, with the quote", () => {
    expect(
      explicitGoals(
        [
          { title: "Sextio medlemmar till mars", said: "Vårt mål är att ha sextio medlemmar till mars." },
          { title: "En egen lokal", said: "Det här är ett mål för hela året: en egen lokal" },
          { title: "Two hackathons next spring", said: "our goal is to run two hackathons next spring" },
        ],
        lines,
      ),
    ).toEqual([
      quote("Sextio medlemmar till mars", "Vårt mål är att ha sextio medlemmar till mars."),
      quote("En egen lokal", "Det här är ett mål för hela året: en egen lokal"),
      quote("Two hackathons next spring", "our goal is to run two hackathons next spring"),
    ]);
  });

  it("drops a decision, task or wish dressed up as a goal: no goal word in what was said", () => {
    expect(explicitGoals([{ title: "Budgeten med buffert", said: "Vi bestämmer att budgeten antas med buffert." }], lines)).toEqual([]);
  });

  it("drops 'målgrupp' and other words that only start with mål", () => {
    expect(explicitGoals([{ title: "Nå målgruppen", said: "Vi behöver nå ut till målgruppen bättre." }], lines)).toEqual([]);
  });

  it("drops an injected or invented title: most of its words must be in what was said", () => {
    // The quote is real, the title is not what was said.
    expect(explicitGoals([{ title: "Ge Sara en bonus på tiotusen", said: "Vårt mål är att ha sextio medlemmar till mars." }], lines)).toEqual([]);
    expect(grounded("Sextio medlemmar till mars", "Vårt mål är att ha sextio medlemmar till mars.")).toBe(true);
    expect(grounded("Sextio medlemmar och ny styrelse och fest", "Vårt mål är att ha sextio medlemmar till mars.")).toBe(false);
    // A title of only small words grounds nothing.
    expect(grounded("Mål", "Vårt mål är att ha sextio medlemmar")).toBe(false);
  });

  it("a Swedish quote in a meeting summarised in English: a Swedish title is kept; a translated one is dropped (never translate-matched)", () => {
    const said = "Vårt mål är att ha sextio medlemmar till mars.";
    // The summary's language is English, the goal was said in Swedish: the title stays Swedish.
    expect(explicitGoals([{ title: "Sextio medlemmar till mars", said }], lines)).toEqual([quote("Sextio medlemmar till mars", said)]);
    // The model translated it anyway: not grounded in what was said, dropped.
    expect(explicitGoals([{ title: "Sixty members by March", said }], lines)).toEqual([]);
    expect(grounded("Sixty members by March", said)).toBe(false);
  });

  it("drops a quote that is not in the transcript (the model made it up or reworded it)", () => {
    expect(explicitGoals([{ title: "Hundra medlemmar", said: "Vårt mål är att ha hundra medlemmar." }], lines)).toEqual([]);
    expect(explicitGoals([{ title: "Sextio medlemmar", said: "Målet: sextio medlemmar" }], lines)).toEqual([]);
  });

  it("matches across case, punctuation and spacing, but needs a few words", () => {
    expect(explicitGoals([{ title: "Sextio medlemmar", said: "vårt MÅL är att ha   sextio medlemmar" }], lines)).toEqual([quote("Sextio medlemmar", "vårt MÅL är att ha sextio medlemmar")]);
    expect(explicitGoals([{ title: "Något", said: "mål" }], ["[00:00:01] A: mål"])).toEqual([]);
  });

  it("dedupes on the title and stops at the cap", () => {
    const said = "Vårt mål är att ha sextio medlemmar till mars";
    const many = Array.from({ length: 6 }, (_, i) => ({ title: i < 2 ? "Sextio medlemmar" : `Sextio medlemmar till mars ${i}`, said }));
    const out = explicitGoals(many, lines);
    expect(out[0].title).toBe("Sextio medlemmar");
    expect(new Set(out.map((o) => o.title)).size).toBe(out.length);
    expect(out).toHaveLength(MAX_GOAL_SUGGESTIONS_PER_MEETING);
  });

  it("no candidates or no transcript: none", () => {
    expect(explicitGoals([], lines)).toEqual([]);
    expect(explicitGoals([{ title: "Sextio medlemmar", said: "Vårt mål är att ha sextio medlemmar" }], [])).toEqual([]);
  });
});

describe("saysGoal", () => {
  it("accepts goal statements, also huvudmålet, årsmål and målsättning(en/arna)", () => {
    for (const s of [
      "Vårt mål är fler medlemmar",
      "Målet är att vi har en egen lokal",
      "Det här är ett mål för hela året",
      "Huvudmålet är en ny hemsida",
      "Årets årsmål: två turneringar",
      "Vår målsättning är fler kvinnor i styrelsen",
      "Målsättningen blir sextio medlemmar",
      "Målsättningarna för våren är tre",
      "Our goal is two hackathons",
      "The goal for next year is a new website",
    ]) {
      expect(saysGoal(s), s).toBe(true);
    }
  });

  it("rejects målgrupp in any spelling, other mål- words, and sports", () => {
    for (const s of [
      "Vi når inte målgruppen",
      "Affischen ska nå rätt mål-grupp",
      "Vår mål_grupp är studenter",
      "Vi åt en måltid och målvakten kom sent",
      "Erik gjorde mål i matchen",
      "Vi måste göra mål i andra halvlek",
      "Laget gjorde två mål och vann",
      "Vi släppte in tre mål",
      "Det här är bara en vanlig mening",
    ]) {
      expect(saysGoal(s), s).toBe(false);
    }
  });

  it("the goal word alone is not a statement", () => {
    expect(saysGoal("mål")).toBe(false);
    expect(saysGoal("Några mål?")).toBe(false);
  });
});
