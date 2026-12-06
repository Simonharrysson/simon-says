import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { actionOwnerRole, agentLines, amiExpected, amiGold, joinWords, meetingRoles, parseSegments, parseWords, summarySentences } from "./bench-ami";
import { draftGold } from "./bench-draft";
import { applyReview, checkGold, parseGold, type Gold } from "./bench-gold";
import { cacheKey, judgeSchema, judgeUser, toMatches } from "./bench-judge";
import { metrics, predictedFrom, sameOwner, scoreMeeting, spread, sumCounts, validMatches, type Pred } from "./bench-score";
import { reviewSheet } from "./bench-sheet";
import { loadExpected, loadLines } from "./notes-run";

// Invented NXT-style snippets (same shape as the AMI manual annotations; no corpus text).
const WORDS = `<?xml version="1.0"?>
<nite:root nite:id="XX01a.A.words" xmlns:nite="http://nite.sourceforge.net/">
   <w nite:id="XX01a.A.words0" starttime="1.20" endtime="1.50">Okay</w>
   <w nite:id="XX01a.A.words1" starttime="1.50" endtime="1.50" punc="true">,</w>
   <w nite:id="XX01a.A.words2" starttime="1.60" endtime="1.90">let's</w>
   <vocalsound nite:id="XX01a.A.words3" starttime="1.9" endtime="2.0" type="laugh"/>
   <w nite:id="XX01a.A.words4" starttime="2.00" endtime="2.30">start</w>
   <w nite:id="XX01a.A.words5" starttime="2.30" endtime="2.30" punc="true">.</w>
   <disfmarker nite:id="XX01a.A.words6" starttime="9.0" endtime="9.0"/>
   <w nite:id="XX01a.A.words7" starttime="9.10" endtime="9.40">Mm</w>
   <w nite:id="XX01a.A.words8" starttime="9.40" endtime="9.40" punc="true">.</w>
   <w nite:id="XX01a.A.words9" starttime="12.0" endtime="12.0" punc="true">.</w>
   <w nite:id="XX01a.A.words10" starttime="20.0" endtime="20.4">Rock &amp; roll</w>
</nite:root>`;

const SEGMENTS = `<?xml version="1.0"?>
<nite:root nite:id="XX01a.A.segs" xmlns:nite="http://nite.sourceforge.net/">
   <segment nite:id="XX01a.sync.1" channel="0" transcriber_start="1.1" transcriber_end="2.4">
      <nite:child href="XX01a.A.words.xml#id(XX01a.A.words0)..id(XX01a.A.words5)"/>
   </segment>
   <segment nite:id="XX01a.sync.2" channel="0" transcriber_start="8.9" transcriber_end="9.5">
      <nite:child href="XX01a.A.words.xml#id(XX01a.A.words6)..id(XX01a.A.words8)"/>
   </segment>
   <segment nite:id="XX01a.sync.3" channel="0" transcriber_start="11.9" transcriber_end="12.1">
      <nite:child href="XX01a.A.words.xml#id(XX01a.A.words9)"/>
   </segment>
   <segment nite:id="XX01a.sync.4" channel="0" transcriber_start="19.9" transcriber_end="20.5">
      <nite:child href="XX01a.A.words.xml#id(XX01a.A.words10)"/>
   </segment>
</nite:root>`;

const MEETINGS = `<meetings>
   <meeting nite:id="m1" observation="XX01a" duration="600">
      <speaker nite:id="XX01a_1" nxt_agent="A" role="UI"/>
      <speaker nite:id="XX01a_2" nxt_agent="B" role="PM"/>
   </meeting>
   <meeting nite:id="m2" observation="XX01b" duration="600">
      <speaker nite:id="XX01b_1" nxt_agent="A" role="ME"/>
   </meeting>
</meetings>`;

const ABSSUMM = `<nite:root>
<abstract nite:id="a"><sentence nite:id="s1">They talked.</sentence></abstract>
<actions nite:id="b">
<sentence nite:id="s2">The Project Manager will book the room.</sentence>
<sentence nite:id="s3">The Industrial Designer will sketch two shapes.</sentence>
<sentence nite:id="s4">The group will meet again.</sentence>
</actions>
<decisions nite:id="c"><sentence nite:id="s5">NA.</sentence></decisions>
<problems nite:id="d"><sentence nite:id="s6">Nobody knows the &quot;budget&quot; yet.</sentence></problems>
</nite:root>`;

describe("AMI converter", () => {
  it("parses words, dropping non-word elements", () => {
    const { order, words } = parseWords(WORDS);
    expect(order).toHaveLength(11);
    expect(words.size).toBe(9);
    expect(words.get("XX01a.A.words10")?.text).toBe("Rock & roll");
    expect(words.get("XX01a.A.words1")?.punc).toBe(true);
  });

  it("parses segment ranges, single ids too", () => {
    const segs = parseSegments(SEGMENTS);
    expect(segs).toHaveLength(4);
    expect(segs[0]).toEqual({ start: 1.1, from: "XX01a.A.words0", to: "XX01a.A.words5" });
    expect(segs[2]).toEqual({ start: 11.9, from: "XX01a.A.words9", to: "XX01a.A.words9" });
  });

  it("joins punctuation onto the word before", () => {
    const w = (text: string, punc = false) => ({ id: text, start: 0, text, punc });
    expect(joinWords([w("Okay"), w(",", true), w("go"), w(".", true)])).toBe("Okay, go.");
  });

  it("builds one line per segment with words, in ms, skipping punctuation-only segments", () => {
    const lines = agentLines("A", WORDS, SEGMENTS);
    expect(lines).toEqual([
      { speaker: "A", startMs: 1100, text: "Okay, let's start." },
      { speaker: "A", startMs: 8900, text: "Mm." },
      { speaker: "A", startMs: 19900, text: "Rock & roll" },
    ]);
  });

  it("reads each meeting's roles by agent letter", () => {
    expect(meetingRoles(MEETINGS, "XX01a")).toEqual({ A: "UI", B: "PM" });
    expect(meetingRoles(MEETINGS, "XX01b")).toEqual({ A: "ME" });
    expect(() => meetingRoles(MEETINGS, "XX99z")).toThrow();
  });

  it("reads summary sections and drops NA", () => {
    expect(summarySentences(ABSSUMM, "actions")).toHaveLength(3);
    expect(summarySentences(ABSSUMM, "decisions")).toEqual([]);
    expect(summarySentences(ABSSUMM, "problems")).toEqual(['Nobody knows the "budget" yet.']);
  });

  it("finds the one role an action names, none for the group or several roles", () => {
    expect(actionOwnerRole("The Marketing Expert will research users.")).toBe("ME");
    expect(actionOwnerRole("The User Interface Designer will draw it.")).toBe("UI");
    expect(actionOwnerRole("The group will meet again.")).toBeNull();
    expect(actionOwnerRole("All members will fill in a form.")).toBeNull();
    expect(actionOwnerRole("The Project Manager and the Industrial Designer will meet.")).toBeNull();
  });

  it("makes coarse gold: PM actions are mine, problems are open questions", () => {
    const g = amiGold("XX01a", ABSSUMM);
    expect(checkGold(g)).toEqual([]);
    expect(g.status).toBe("coarse");
    expect(g.me).toBe("Project Manager");
    expect(g.items.map((i) => [i.id, i.category, i.owner ?? null])).toEqual([
      ["A1", "my_commitment", "Project Manager"],
      ["A2", "other_commitment", "Industrial Designer"],
      ["A3", "other_commitment", null],
      ["P1", "open_question", null],
    ]);
  });

  it("names speakers by role in the expected file", () => {
    const e = amiExpected("XX01a", { A: "UI", B: "PM" });
    expect(e.speakerNames).toEqual({ A: "User Interface Designer", B: "Project Manager" });
  });
});

const gold = (items: Gold["items"], me: string | null = "Elin Ström"): Gold => ({ meeting: "m", source: "fixture", status: "reviewed", me, items });

describe("gold", () => {
  it("accepts a valid gold and rejects broken ones", () => {
    const ok = gold([{ id: "G1", category: "my_commitment", text: "Send the deck", owner: "Elin Ström", claude_can_start: true }]);
    expect(checkGold(ok)).toEqual([]);
    expect(parseGold(JSON.stringify(ok)).items).toHaveLength(1);
    const bad = gold([
      { id: "G1", category: "decision", text: "x", claude_can_start: true },
      { id: "G1", category: "nonsense" as never, text: "" },
    ]);
    const problems = checkGold(bad);
    expect(problems.some((p) => p.includes("claude_can_start only on commitments"))).toBe(true);
    expect(problems.some((p) => p.includes("duplicate id"))).toBe(true);
    expect(problems.some((p) => p.includes("category"))).toBe(true);
    expect(problems.some((p) => p.includes("text missing"))).toBe(true);
    expect(checkGold(gold([{ id: "G1", category: "my_commitment", text: "x" }], null))).toContain("item 1: my_commitment without a recorder (me: null)");
    expect(() => parseGold(JSON.stringify(bad))).toThrow();
    expect(checkGold({ ...ok, status: "maybe" })).toContain('status "maybe" unknown');
  });

  it("applies a review: drops, fixes, adds; reviewed only when done", () => {
    const draft: Gold = {
      ...gold([
        { id: "G1", category: "my_commitment", text: "Write a price list", owner: "Elin Ström", atMs: 1000, quote: "q" },
        { id: "G2", category: "decision", text: "Open house 14 Feb" },
      ]),
      status: "draft – unreviewed",
    };
    const reviewed = applyReview(draft, {
      meeting: "m",
      done: true,
      items: [
        { id: "G1", keep: true, category: "suggestion", text: "Mentor suggests a price list", owner: "Elin Ström", due: "", claude_can_start: true },
        { id: "G2", keep: false, category: "decision", text: "Open house 14 Feb" },
        { id: "N3", keep: true, category: "date", text: "Grant closes 15 Jan", owner: "", due: "15 Jan" },
        { id: "N4", keep: true, category: "decision", text: "  " },
      ],
    });
    expect(reviewed.status).toBe("reviewed");
    expect(reviewed.items).toEqual([
      { id: "G1", category: "suggestion", text: "Mentor suggests a price list", atMs: 1000, quote: "q" },
      { id: "N3", category: "date", text: "Grant closes 15 Jan", due: "15 Jan" },
    ]);
    expect(applyReview(draft, { meeting: "m", done: false, items: [] }).status).toBe("draft – unreviewed");
    expect(() => applyReview(draft, { meeting: "other", done: true, items: [] })).toThrow();
  });

  it("turns a model draft into a draft gold, the commitment side following the owner", () => {
    const g = draftGold("m", "Elin Ström", {
      items: [
        { category: "other_commitment", text: "I send it", owner: "Elin", at: "01:05", quote: "jag skickar" },
        { category: "my_commitment", text: "Draft the plan", at: "2:03", quote: "q", claude_can_start: true },
        { category: "my_commitment", text: "Call them", owner: "Gunnar Wik", at: "x", quote: "q" },
        { category: "suggestion", text: "A price list", owner: "Elin", due: "x", at: "00:10", quote: "q" },
      ],
    });
    expect(g.status).toBe("draft – unreviewed");
    expect(checkGold(g)).toEqual([]);
    expect(g.items.map((i) => [i.category, i.owner, i.atMs])).toEqual([
      ["my_commitment", "Elin", 65_000],
      ["my_commitment", "Elin Ström", 123_000],
      ["other_commitment", "Gunnar Wik", undefined],
      ["suggestion", undefined, 10_000],
    ]);
    expect(g.items[1].claude_can_start).toBe(true);
    expect(g.items[3].due).toBeUndefined();
  });

  it("writes a review sheet that embeds the labels safely", () => {
    const html = reviewSheet([{ ...gold([{ id: "G1", category: "decision", text: "</script><b>x" }]), title: "T", minutes: 5 }]);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toContain("</script><b>");
    expect(html).toContain("\\u003c/script\\u003e");
  });
});

const p = (id: string, category: Pred["category"], owner: string | null = null, due: string | null = null): Pred => ({ id, category, text: id, owner, due });

describe("scoring", () => {
  it("maps engine items to categories; mine by owner, as Hem does", () => {
    const preds = predictedFrom(
      [
        { id: "a1", section: "action", text: "Send", owner: "Elin" },
        { id: "a2", section: "action", text: "Call", owner: "Gunnar Wik", due: "fre" },
        { id: "a3", section: "action", text: "Someone" },
        { id: "a1-t", section: "action", text: "Send", owner: "Elin", copyOf: "a1" },
        { id: "d1", section: "decision", text: "Open house" },
        { id: "n1", section: "note", text: "Talked" },
        { id: "c1", section: "action", text: "Old", owner: "Elin", carried: true },
      ],
      "Elin Ström",
    );
    expect(preds.map((x) => [x.id, x.category, x.due])).toEqual([
      ["a1", "my_commitment", null],
      ["a2", "other_commitment", "fre"],
      ["a3", "other_commitment", null],
      ["d1", "decision", null],
    ]);
  });

  it("keeps valid matches, each prediction once, a gold item possibly several times", () => {
    const ms = validMatches(
      [
        { pred: "a", gold: "G1", dueMatch: null },
        { pred: "a", gold: "G2", dueMatch: null },
        { pred: "b", gold: "G1", dueMatch: null },
        { pred: "zz", gold: "G1", dueMatch: null },
        { pred: "c", gold: "G9", dueMatch: null },
      ],
      ["a", "b", "c"],
      ["G1", "G2"],
    );
    expect(ms).toEqual([
      { pred: "a", gold: "G1", dueMatch: null },
      { pred: "b", gold: "G1", dueMatch: null },
    ]);
  });

  it("compares owners by full or first name, and 'jag' for the recorder", () => {
    expect(sameOwner("Elin", "Elin Ström", "Elin Ström")).toBe(true);
    expect(sameOwner("jag", "Elin Ström", "Elin Ström")).toBe(true);
    expect(sameOwner("Gunnar", "Elin Ström", "Elin Ström")).toBe(false);
    expect(sameOwner("Gunnar", "Gunnar Wik", null)).toBe(true);
    expect(sameOwner(null, "Gunnar Wik", null)).toBe(false);
  });

  it("counts per category, owner, date, suggestion→task and unsupported tasks", () => {
    const g = gold([
      { id: "G1", category: "my_commitment", text: "x", owner: "Elin Ström", due: "torsdag" },
      { id: "G2", category: "other_commitment", text: "x", owner: "Gunnar Wik", due: "fredag" },
      { id: "G3", category: "suggestion", text: "x" },
      { id: "G4", category: "decision", text: "x" },
      { id: "G5", category: "open_question", text: "x" },
      { id: "G6", category: "date", text: "x", due: "15 jan" },
    ]);
    const preds = [
      p("t1", "my_commitment", "Elin", "Torsdag"),
      p("t2", "my_commitment", "Elin"), // G2's task with the wrong owner
      p("t3", "my_commitment", "Elin"), // a suggestion turned into a task
      p("t4", "other_commitment", "Ida"), // nothing in the gold
      p("d1", "decision"),
      p("d2", "decision"), // a second part of G4
      p("d3", "decision"), // nothing
    ];
    const { counts: c, errors } = scoreMeeting(g, preds, [
      { pred: "t1", gold: "G1", dueMatch: false }, // same words: right whatever the judge said
      { pred: "t2", gold: "G2", dueMatch: false },
      { pred: "t3", gold: "G3", dueMatch: null },
      { pred: "d1", gold: "G4", dueMatch: null },
      { pred: "d2", gold: "G4", dueMatch: null },
    ]);
    expect(c.byCategory.my_commitment).toEqual({ pred: 3, gold: 1, tpPred: 1, tpGold: 1 });
    expect(c.byCategory.other_commitment).toEqual({ pred: 1, gold: 1, tpPred: 0, tpGold: 0 });
    expect(c.commitment).toEqual({ pred: 4, gold: 2, tpPred: 2, tpGold: 2 });
    expect(c.byCategory.decision).toEqual({ pred: 3, gold: 1, tpPred: 2, tpGold: 1 });
    expect(c.owner).toEqual({ ok: 1, total: 2 });
    expect(c.date).toEqual({ ok: 1, total: 2 });
    expect(c.suggestionToTask).toBe(1);
    expect(c.unsupportedTask).toBe(1);
    expect(c.unsupportedDecision).toBe(1);
    expect(c.splits).toBe(1);
    expect(c.confusion.suggestion).toEqual({ my_commitment: 1 });
    expect(c.confusion.none).toEqual({ other_commitment: 1, decision: 1 });
    expect(c.confusion.date).toEqual({ missed: 1 });
    expect(errors.suggestionToTask).toEqual([{ pred: "t3", gold: "G3" }]);
    expect(errors.wrongOwner).toEqual([{ pred: "t2", gold: "G2" }]);
    expect(errors.missed).toEqual(["G5", "G6"]);

    const m = metrics(c);
    expect(m.commitmentPrecision).toBe(0.5);
    expect(m.commitmentRecall).toBe(1);
    expect(m.precision.decision).toBeCloseTo(2 / 3);
    expect(m.recall.decision).toBe(1);
    expect(m.precision.suggestion).toBeNull();
    expect(m.recall.date).toBeNull();
    expect(m.ownerAccuracy).toBe(0.5);
    expect(m.falseTaskRate).toBe(0.5);
  });

  it("pools meetings and spreads over runs", () => {
    const g = gold([{ id: "G1", category: "decision", text: "x" }]);
    const one = scoreMeeting(g, [p("d1", "decision")], [{ pred: "d1", gold: "G1", dueMatch: null }]).counts;
    const none = scoreMeeting(g, [p("d1", "decision")], []).counts;
    const all = sumCounts([one, none]);
    expect(all.byCategory.decision).toEqual({ pred: 2, gold: 2, tpPred: 1, tpGold: 1 });
    expect(all.meetings).toBe(2);
    expect(metrics(sumCounts([])).commitmentPrecision).toBeNull();
    expect(spread([0.5, null, 1])).toEqual({ min: 0.5, mean: 0.75, max: 1 });
    expect(spread([null])).toBeNull();
  });
});

describe("judge", () => {
  const golds = [
    { id: "P1", category: "open_question" as const, text: "Is the budget enough?" },
    { id: "A1", category: "other_commitment" as const, text: "Draw shapes", owner: "Designer", due: "Friday" },
  ];
  const preds = [p("a7", "other_commitment", "Designer", "fre"), p("d2", "decision")];

  it("shows no categories and uses neutral ids", () => {
    const u = judgeUser(golds, preds);
    expect(u).toContain("G1: Is the budget enough?");
    expect(u).toContain("G2: Draw shapes (owner: Designer) (date: Friday)");
    expect(u).toContain("N1: a7 (owner: Designer) (due: fre)");
    expect(u).not.toMatch(/commitment|open_question|decision/);
  });

  it("maps the judge's ids back, also when it quotes text, and drops unknown ids", () => {
    expect(
      toMatches(
        {
          pairs: [
            { n: "N1", g: "G2", due_match: "yes" },
            { n: "n2", g: "g1", due_match: "n/a" },
            { n: "N9", g: "G1", due_match: "no" },
            { n: "a7 (owner: Designer)", g: "Draw shapes (owner: Designer)", due_match: "no" },
          ],
        },
        golds,
        preds,
      ),
    ).toEqual([
      { pred: "a7", gold: "A1", dueMatch: true },
      { pred: "d2", gold: "P1", dueMatch: null },
      { pred: "a7", gold: "A1", dueMatch: false },
    ]);
  });

  it("constrains ids to this call's items", () => {
    const s = judgeSchema(2, 3);
    const item = s.properties.pairs.items.properties;
    expect(item.g.enum).toEqual(["G1", "G2"]);
    expect(item.n.enum).toEqual(["N1", "N2", "N3"]);
  });

  it("caches by content: same lists same key, any change a new key", () => {
    expect(cacheKey(golds, preds)).toBe(cacheKey(golds, preds));
    expect(cacheKey(golds, preds)).not.toBe(cacheKey(golds, [preds[0]]));
    expect(cacheKey(golds, preds)).not.toBe(cacheKey([{ ...golds[0], text: "Other" }, golds[1]], preds));
  });
});

describe("the invented bench fixtures (fixtures/notes/bench-*)", () => {
  // `npm run bench -- --source fixtures --check` as a test: every gold is valid, every speaker named,
  // and each rule the bench measures has a fixture whose gold says what the engine must (not) write.
  const dir = join("fixtures", "notes");
  const names = readdirSync(dir)
    .filter((f) => f.startsWith("bench-") && f.endsWith(".gold.json"))
    .map((f) => f.slice(0, -".gold.json".length));
  const gold = (n: string) => parseGold(readFileSync(join(dir, `${n}.gold.json`), "utf8"));

  it("every gold is valid, names its file, and every speaker in the transcript has a name", () => {
    expect(names.length).toBeGreaterThanOrEqual(6);
    for (const n of names) {
      const g = gold(n);
      expect(g.meeting, n).toBe(n);
      expect(g.status, n).toBe("reviewed");
      const lines = loadLines(join(dir, `${n}.jsonl`));
      const speakers = loadExpected(join(dir, `${n}.expected.json`)).speakerNames ?? {};
      expect(lines.length, n).toBeGreaterThan(0);
      for (const l of lines) expect(speakers[l.speaker], `${n}: ${l.speaker}`).toBeTruthy();
    }
  });

  it("lean decisions: routine details are not in the gold, only the plan-changing decisions", () => {
    const g = gold("bench-lean-decisions");
    expect(g.items.filter((i) => i.category === "decision").map((i) => i.id)).toEqual(["G1", "G2"]);
    const text = g.items.map((i) => i.text.toLowerCase()).join(" ");
    for (const routine of ["mejllista", "engelska", "formulär", "kanelbull", "rum"]) expect(text).not.toContain(routine);
  });

  it("outside the group's work: someone's own admin, feedback on another group and small talk are nothing; a supervisor's suggestion is a task only when taken on", () => {
    const g = gold("bench-outside-work");
    const text = g.items.map((i) => i.text.toLowerCase()).join(" ");
    for (const outside of ["library", "statistics", "reflection", "group four", "concert", "folder", "room b"]) expect(text).not.toContain(outside);
    // The supervisor's suggestion to the recorder, accepted: the recorder's task.
    expect(g.items.find((i) => i.id === "G2")).toMatchObject({ category: "my_commitment", owner: g.me });
    // The supervisor's suggestion to the whole group, not taken on: a suggestion.
    expect(g.items.find((i) => i.id === "G3")?.category).toBe("suggestion");
    // An absent person's task, owner as the line says it.
    expect(g.items.find((i) => i.id === "G4")).toMatchObject({ category: "other_commitment", owner: "Oskar" });
  });
});
