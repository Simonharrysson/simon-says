import { describe, expect, it } from "vitest";
import type { NotesItem } from "@/lib/notes/schema";
import { checkExpected, matches, score, scorePasses, scoreTerse, type Expected } from "./notes-score";

const item = (id: string, section: NotesItem["section"], text: string, owner?: string): NotesItem => ({ id, section, text, ...(owner ? { owner } : {}) });

describe("matches", () => {
  it("matches whole words by default", () => {
    expect(matches("Kick-off on the 22nd", [["2nd"]])).toBe(false);
    expect(matches("Kick-off on the 2nd", [["2nd"]])).toBe(true);
    expect(matches("Avgiften höjs 15 %", [["5 %"]])).toBe(false);
    expect(matches("Avgiften höjs 5 %.", [["5 %"]])).toBe(true);
    expect(matches("Buy cardboard boxes", [["card"]])).toBe(false);
  });
  it("a * drops the boundary on its side (stems, Swedish compounds)", () => {
    expect(matches("Årsavgiften höjs", [["avgift"]])).toBe(false);
    expect(matches("Årsavgiften höjs", [["*avgift*"]])).toBe(true);
    expect(matches("Skicka fakturorna", [["faktur*"]])).toBe(true);
  });
  it("ignores case and thousands separators; every group must hit", () => {
    expect(matches("Högst 40 000 kr", [["40000"], ["kr"]])).toBe(true);
    expect(matches("Högst 40 000 kr", [["40000"], ["euro"]])).toBe(false);
  });
});

describe("score", () => {
  const expected: Expected = {
    speakerNames: { a: "Tom Reeves", b: "Priya Shah" },
    decisions: [{ key: "D1", text: "Open day 15 March", match: [["15"], ["march"]] }],
    action_items: [{ key: "A1", owner: "Priya Shah", text: "Email sponsors", match: [["sponsor*"]] }],
    must_not: [
      { key: "M1", text: "old owner", sections: ["action"], match: [["sponsor*"]], owner: "Tom Reeves" },
      { key: "M2", text: "reversed", sections: ["decision"], match: [["mower*"]], unless: [["reversed", "next meeting"]], fromMs: 100_000 },
    ],
  };
  const final = [item("n1", "decision", "Open day 15 March"), item("n2", "action", "Email sponsors", "Priya Shah")];

  it("finds expected items with the right owner", () => {
    const s = score(final, expected);
    expect([s.found, s.total, s.mustNot.length]).toEqual([2, 2, 0]);
  });
  it("owner switch: the old owner's name in the text also counts", () => {
    const s = score([...final, item("n3", "action", "Tom emails the sponsors")], expected);
    expect(s.mustNot.map((l) => l.split(" ")[0])).toEqual(["M1"]);
  });
  it("live: 2+ ticks in a row fail, a single tick is a warning; ticks before fromMs are ignored", () => {
    const mower = item("n4", "decision", "Buy the mower");
    const ticks = [
      { atMs: 45_000, items: [mower] },
      { atMs: 90_000, items: [mower] },
      { atMs: 135_000, items: [mower] },
      { atMs: 180_000, items: [{ ...mower, text: "Mower purchase reversed" }] },
    ];
    expect(score(final, expected, ticks).mustNotPersistent).toEqual([]);
    expect(score(final, expected, ticks).mustNotLive.length).toBe(1);
    const lingering = [...ticks.slice(0, 3), { atMs: 180_000, items: [mower] }];
    expect(score(final, expected, lingering).mustNotPersistent.length).toBe(1);
  });
  it("checkExpected flags a must_not that matches an expected item", () => {
    expect(checkExpected(expected)).toEqual([]);
    expect(checkExpected({ ...expected, must_not: [{ key: "X", text: "", sections: ["action"], match: [["sponsor*"]] }] })).toEqual(["X matches expected A1"]);
  });
});

describe("agenda mode", () => {
  const people = [
    { name: "Anna Berg", role: "Kassör" },
    { name: "Bo Ek", role: "Ordförande" },
  ];
  const agenda: NonNullable<Expected["agenda"]> = {
    profile: "veckomote",
    items: [
      { key: "ag-1", label: "Må-runda", role: "checkin" },
      { key: "ag-2", label: "Från förra veckan", role: "followup" },
      { key: "ag-3", label: "Event", role: "topic" },
      { key: "ag-4", label: "Ekonomi", role: "topic" },
    ],
  };
  const points = Array.from({ length: 10 }, (_, k) => ({ key: `D${k}`, text: `Punkt${k}x`, anchor: "ag-3", match: [[`punkt${k}x`]] }));
  const expected: Expected = {
    speakerNames: { a: "Anna Berg", b: "Bo Ek" },
    agenda,
    people,
    decisions: points,
    action_items: [{ key: "A1", owner: "Anna Berg", ownerLabel: "Kassör", anchor: "ag-4", text: "Betala hyran", match: [["hyra*"]] }],
    carried: [
      { id: "c1", owner: "Bo Ek", text: "Boka banan", done: true },
      { id: "c2", owner: "Anna Berg", text: "Betala februarihyran", done: true },
    ],
    checkin: { match: [["tandläkar*", "vinterdäck*"]] },
  };
  const carried = (done2: boolean): NotesItem[] => [
    { id: "c1", section: "action", text: "Boka banan", owner: "Bo Ek", carried: true, anchor: "ag-2", done: true },
    { id: "c2", section: "action", text: "Betala februarihyran", owner: "Anna Berg", carried: true, anchor: "ag-2", ...(done2 ? { done: true } : {}) },
  ];
  const decisions = (wrong: number): NotesItem[] =>
    points.map((p, k) => ({ id: `n${k + 1}`, section: "decision", text: `Punkt${k}x`, anchor: k < wrong ? "ag-4" : "ag-3" }));
  const hyra: NotesItem = { id: "n20", section: "action", text: "Betala hyran", owner: "Anna Berg", anchor: "ag-4" };
  const final = (wrong: number, done2 = true) => [...carried(done2), ...decisions(wrong), hyra];

  it("placement: 9 of 10 under the expected item passes, 8 of 10 fails", () => {
    const nine = score(final(1), expected);
    expect(nine.placement).toEqual({ ok: 10, total: 11 });
    const ten = decisions(1).map((d) => (d.id === "n1" ? { ...d, anchor: "ag-3" } : d));
    expect(score([...carried(true), ...ten, hyra], expected).placement).toEqual({ ok: 11, total: 11 });
    // exactly 9 of 10 anchored points: the action sits right, 1 of 10 decisions wrong -> 10/11 >= 0.9
    const wrongNine = score(final(1), { ...expected, action_items: [] });
    expect(wrongNine.placement).toEqual({ ok: 9, total: 10 });
    expect(scorePasses(wrongNine)).toBe(true);
    const wrongTwo = score(final(2), { ...expected, action_items: [] });
    expect(wrongTwo.placement).toEqual({ ok: 8, total: 10 });
    expect(scorePasses(wrongTwo)).toBe(false);
  });
  it("roles: the owner's role equals ownerLabel", () => {
    expect(score(final(0), expected).roles).toEqual({ ok: 1, total: 1 });
    const wrong = { ...expected, action_items: [{ ...expected.action_items![0], ownerLabel: "Ordförande" }] };
    expect(score(final(0), wrong).roles).toEqual({ ok: 0, total: 1 });
    expect(scorePasses(score(final(0), wrong))).toBe(false);
  });
  it("followup: a carried task expected done but not fails", () => {
    expect(score(final(0, true), expected).followup).toEqual({ ok: 2, total: 2 });
    const s = score(final(0, false), expected);
    expect(s.followup).toEqual({ ok: 1, total: 2 });
    expect(scorePasses(s)).toBe(false);
  });
  it("checkinLeaks with Må-runda hiding on (opt-in): a Må-runda line in the notes, final or live, or an item under checkin/followup", () => {
    const on = { hideCheckin: true };
    expect(score(final(0), expected, [], on).checkinLeaks).toEqual([]);
    expect(scorePasses(score(final(0), expected, [], on))).toBe(true);
    const leak = item("n30", "action", "Jag ska boka tandläkaren", "Bo Ek");
    const s = score([...final(0), leak], expected, [], on);
    expect(s.checkinLeaks.length).toBe(1);
    expect(scorePasses(s)).toBe(false);
    const live = score(final(0), expected, [{ atMs: 45_000, items: [leak] }], on);
    expect(live.checkinLeaks.length).toBe(1);
    const underCheckin = score([...final(0), { id: "n31", section: "note", text: "Alla mår bra.", anchor: "ag-1" }], expected, [], on);
    expect(underCheckin.checkinLeaks.length).toBe(1);
    const underFollowup = score([...final(0), { id: "n32", section: "note", text: "Hyran.", anchor: "ag-2" }], expected, [], on);
    expect(underFollowup.checkinLeaks.length).toBe(1);
  });
  it("checkinLeaks by default (hiding off): Må-runda content and items under it are ordinary notes; under followup still leaks", () => {
    const leak = item("n30", "action", "Jag ska boka tandläkaren", "Bo Ek");
    expect(score([...final(0), leak], expected).checkinLeaks).toEqual([]);
    expect(score(final(0), expected, [{ atMs: 45_000, items: [leak] }]).checkinLeaks).toEqual([]);
    expect(score([...final(0), { id: "n31", section: "note", text: "Alla mår bra.", anchor: "ag-1" }], expected).checkinLeaks).toEqual([]);
    expect(score([...final(0), { id: "n32", section: "note", text: "Hyran.", anchor: "ag-2" }], expected).checkinLeaks.length).toBe(1);
  });
  it("v1 expected files: the new bars are empty and pass", () => {
    const s = score([item("n1", "decision", "Open day 15 March")], { decisions: [{ key: "D", text: "Open day 15 March", match: [["15"]] }] });
    expect([s.placement, s.roles, s.followup, s.checkinLeaks]).toEqual([{ ok: 0, total: 0 }, { ok: 0, total: 0 }, { ok: 0, total: 0 }, []]);
    expect(scorePasses(s)).toBe(true);
  });
  it("checkExpected: an anchor missing from agenda.items, a bad ownerLabel, an unknown carried id", () => {
    expect(checkExpected(expected)).toEqual([]);
    const bad: Expected = {
      ...expected,
      decisions: [{ ...points[0], anchor: "ag-9" }],
      action_items: [{ ...expected.action_items![0], ownerLabel: "Ordförande" }],
      carried: [{ id: "x1", owner: "Anna Berg", text: "t", done: false }],
    };
    const problems = checkExpected(bad).join("\n");
    expect(problems).toMatch(/D0: anchor ag-9 is not in agenda\.items/);
    expect(problems).toMatch(/A1: ownerLabel/);
    expect(problems).toMatch(/carried x1/);
    const checkinAnchor: Expected = { ...expected, decisions: [{ ...points[0], anchor: "ag-1" }] };
    expect(checkExpected(checkinAnchor).join("\n")).toMatch(/D0: anchor ag-1 is a checkin item/);
  });
});

describe("concrete tasks: done_when", () => {
  const expected: Expected = {
    action_items: [
      { key: "A1", owner: "Ville Strand", text: "Boka Folkets hus", match: [["folkets hus"]], done_when: [["*avtal*"], ["påskriv*"]] },
      { key: "A3", owner: "Hanna Lind", text: "Köpa spel", match: [["*spel*"]], done_when: null },
    ],
  };
  const a1: NotesItem = { id: "n1", section: "action", text: "Boka Folkets hus", owner: "Ville Strand", doneWhen: "hyresavtalet är påskrivet" };
  const a3: NotesItem = { id: "n2", section: "action", text: "Köpa tre spel", owner: "Hanna Lind" };

  it("said and matching, not said and empty → passes", () => {
    const s = score([a1, a3], expected);
    expect(s.doneWhen).toEqual({ ok: 2, total: 2 });
    expect(scorePasses(s)).toBe(true);
  });

  it("an invented done_when, or a missing one, fails", () => {
    const s = score([{ ...a1, doneWhen: undefined }, { ...a3, doneWhen: "spelen är köpta" }], expected);
    expect(s.doneWhen).toEqual({ ok: 0, total: 2 });
    expect(scorePasses(s)).toBe(false);
    expect(s.recall.filter((l) => l.startsWith("WRONG"))).toHaveLength(2);
  });
});

describe("discussion points (Diskuterat, meetings without an agenda)", () => {
  const expected: Expected = {
    decisions: [{ key: "D1", text: "Vi öppnar 1 juni", match: [["1 juni"]] }],
    points: {
      min: 2,
      max: 3,
      byMs: 300_000,
      topics: [
        { key: "P1", text: "Personalen i sommar", match: [["personal*"]] },
        { key: "P2", text: "Tillståndet", match: [["tillstånd*"]] },
      ],
    },
    must_not: [{ key: "M1", text: "Small talk as a point", sections: ["note"], match: [["väder*"]] }],
  };
  const final = [
    item("n1", "decision", "Vi öppnar 1 juni"),
    item("n2", "note", "Personalen: två elever på dagtid, kvällarna delas"),
    item("n3", "note", "Tillståndet kostar 4 800 kr och tar sex veckor"),
  ];
  const live = (atMs: number, items: NotesItem[]) => ({ atMs, items });

  it("passes with the points in range, every topic covered, live in time and at a calm pace", () => {
    const ticks = [live(90_000, []), live(240_000, [final[1]]), live(480_000, [final[1], final[2]]), live(700_000, final)];
    const s = score(final, expected, ticks);
    expect(s.points).toEqual({ count: 2, problems: [] });
    expect(scorePasses(s)).toBe(true);
  });

  it("fails when the points only appear in the final pass (the empty-protokoll bug)", () => {
    const s = score(final, expected, [live(240_000, []), live(480_000, []), live(700_000, [final[0]])]);
    expect(s.points?.problems).toEqual(["none live by 300 s of meeting time"]);
    expect(scorePasses(s)).toBe(false);
  });

  it("fails on too few, too many or a missing topic", () => {
    expect(score([final[0], final[1]], expected).points?.problems).toEqual(["1 in the final notes, want 2–3", "P2 missing: Tillståndet"]);
    const many = [...final, item("n4", "note", "a"), item("n5", "note", "b")];
    expect(score(many, expected).points?.problems).toEqual(["4 in the final notes, want 2–3"]);
  });

  it("one line never covers two topics", () => {
    const merged = [final[0], item("n2", "note", "Personalen väntar på tillståndet"), item("n3", "note", "Öppettider")];
    expect(score(merged, expected).points?.problems).toEqual(["P2 missing: Tillståndet"]);
  });

  it("fails on transcript-like pace: more than one point per two minutes live", () => {
    const burst = [item("a", "note", "x"), item("b", "note", "y"), item("c", "note", "z")];
    const s = score(final, expected, [live(150_000, burst)]);
    expect(s.points?.problems).toEqual(["3 live at tick 1 (150 s), at most 2 (one per 2 min)"]);
  });

  it("small talk as a point is a must_not hit; fixtures without points are not scored on them", () => {
    expect(score([...final, item("n9", "note", "Väderprognosen för veckan")], expected).mustNot).toHaveLength(1);
    expect(score(final, { decisions: expected.decisions }).points).toBeUndefined();
  });

  it("checkExpected catches a bad points block", () => {
    expect(checkExpected({ points: { min: 3, max: 2 } })).toEqual(["points: min 3 / max 2 out of order"]);
    expect(checkExpected({ points: { min: 0, max: 1, topics: [{ key: "P1", text: "Glass", match: [["mejeri*"]] }] } })).toEqual([
      "P1: text does not satisfy its match",
    ]);
  });
});

describe("terse notes (scoreTerse)", () => {
  const agenda: Expected = { agenda: { profile: "veckomote", items: [{ key: "ag-1", label: "Rekrytering", role: "topic" }] } };
  const n = (id: string, text: string, anchor = "ag-1"): NotesItem => ({ id, section: "note", text, anchor });
  const d = (id: string): NotesItem => ({ id, section: "decision", text: "Intervjuer bokas via en länk till alla sökande i god tid före jul", anchor: "ag-1" });
  const t = (id: string): NotesItem => ({ id, section: "action", text: "Skicka länken", anchor: "ag-1" });

  it("three short facts per item pass, however many decisions and tasks there are", () => {
    const items = [n("n1", "14 svar, 12 aktuella."), n("n2", "Formuläret är stängt."), n("n3", "Fyra tas in nu."), d("n4"), d("n5"), t("n6"), t("n7"), t("n8")];
    const s = scoreTerse(items, agenda, [{ items, atMs: 60_000 }]);
    expect(s).toEqual({ maxPerItem: 3, medianWords: 4, problems: [] });
    expect(scorePasses(score(items, agenda, [{ items, atMs: 60_000 }]))).toBe(true);
  });

  it("a 4th fact under one item fails, also when it was only live", () => {
    const four = [n("n1", "a"), n("n2", "b"), n("n3", "c"), n("n4", "d")];
    expect(scoreTerse(four, agenda).problems).toEqual(["4 note lines under ag-1 in the final notes, at most 3"]);
    const s = scoreTerse(four.slice(0, 3), agenda, [{ items: four, atMs: 45_000 }]);
    expect(s.maxPerItem).toBe(4);
    expect(s.problems).toEqual(["4 note lines under ag-1 live at tick 1, at most 3"]);
    // Facts under two items are counted per item.
    expect(scoreTerse([n("n1", "a"), n("n2", "b"), n("n3", "c", "notes"), n("n4", "d", "notes")], agenda).problems).toEqual([]);
  });

  it("narrated lines fail the median-words bar; decisions are never counted", () => {
    const long = "Det påpekades att formuläret har stängts och att det har kommit in fjorton svar varav tolv är aktuella";
    const s = scoreTerse([n("n1", long), n("n2", long), n("n3", "Kort."), d("n4")], agenda);
    expect(s.medianWords).toBe(18);
    expect(s.problems).toEqual(["median 18 words per note line, at most 14"]);
    expect(scorePasses(score([n("n1", long)], agenda))).toBe(false);
  });

  it("without an agenda only the words bar applies; no notes pass", () => {
    const v1 = [1, 2, 3, 4, 5].map((k) => ({ id: `n${k}`, section: "note" as const, text: "Lokalen: två alternativ, hyran avgör." }));
    expect(scoreTerse(v1, {})).toEqual({ maxPerItem: null, medianWords: 5, problems: [] });
    expect(scoreTerse([], {}).problems).toEqual([]);
  });
});
