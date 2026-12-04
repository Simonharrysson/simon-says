import { describe, expect, it } from "vitest";
import { hitHref, MARK_END, MARK_START, resultHref, searchTerms, snippetParts, snippetText, toResults, topSnippets, type SearchResult } from "./query";

// Sök (0101): the words sent to search_meetings, the snippets it returns, and where hits link.
// Fictional data.

const m = (s: string) => `${MARK_START}${s}${MARK_END}`;

describe("searchTerms", () => {
  it("keeps letters and digits only: never tsquery syntax", () => {
    expect(searchTerms("budget' & !möten | <-> lokal:* (12 000)")).toEqual(["budget", "möten", "lokal", "12", "000"]);
  });

  it("lower case, NFC, each word once, 2–40 characters, at most 8", () => {
    expect(searchTerms("Budget BUDGET i Åre")).toEqual(["budget", "åre"]);
    // "å" as a plus combining ring (NFD) is the same word.
    expect(searchTerms("Åre")).toEqual(["åre"]);
    expect(searchTerms("x".repeat(41) + " ok")).toEqual(["ok"]);
    expect(searchTerms("ett två tre fyra fem sex sju åtta nio tio")).toHaveLength(8);
  });

  it("nothing to search: empty", () => {
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms("  ?! - ")).toEqual([]);
    expect(searchTerms(undefined as unknown as string)).toEqual([]);
  });
});

describe("snippetParts", () => {
  it("splits the database's markers into marked runs", () => {
    expect(snippetParts(`Vi tar ${m("budgeten")} och ${m("Anna")} bokar`)).toEqual([
      { text: "Vi tar ", mark: false },
      { text: "budgeten", mark: true },
      { text: " och ", mark: false },
      { text: "Anna", mark: true },
      { text: " bokar", mark: false },
    ]);
  });

  it("is never HTML: tags stay text", () => {
    const parts = snippetParts(`<b>${m("<script>")}</b>`);
    expect(parts).toEqual([
      { text: "<b>", mark: false },
      { text: "<script>", mark: true },
      { text: "</b>", mark: false },
    ]);
  });

  it("an unclosed marker marks to the end; a stray end is dropped; whitespace collapses", () => {
    expect(snippetParts(`a${MARK_END}b  ${MARK_START}c\n d`)).toEqual([
      { text: "ab ", mark: false },
      { text: "c d", mark: true },
    ]);
    expect(snippetText(`Vi ${m("kör")}`)).toBe("Vi kör");
  });
});

const row = (over: Record<string, unknown> = {}) => ({
  kind: "meeting",
  id: "m1",
  org_id: "o1",
  org_name: "Paddelklubben",
  org_kind: "forening",
  context_id: null,
  context_name: null,
  title: "Styrelsemöte",
  started_at: "2026-11-26T18:00:00+00:00",
  score: 0.8,
  hits: [
    { source: "decision", text: `${m("Budgeten")} blir 12 000 kr`, item_id: "d1", at_ms: 300000, who: null, rank: 0.5 },
    { source: "transcript", text: "Vi tar budgeten", item_id: null, at_ms: 290000, who: "Karin Sjö", rank: "0.25" },
  ],
  ...over,
});

describe("toResults", () => {
  it("maps rows; skips malformed rows and hits", () => {
    const r = toResults([row(), { kind: "nope" }, row({ id: null }), row({ id: "m2", hits: [{ source: "weird", text: "x" }, { source: "title", text: "" }] })]);
    expect(r.map((x) => x.id)).toEqual(["m1", "m2"]);
    expect(r[0].hits[1]).toEqual({ source: "transcript", text: "Vi tar budgeten", itemId: null, atMs: 290000, who: "Karin Sjö", rank: 0.25 });
    expect(r[1].hits).toEqual([]);
    expect(toResults(null)).toEqual([]);
  });
});

describe("links", () => {
  const [r] = toResults([row()]);

  it("a förening meeting, a Privat recording, an import", () => {
    expect(resultHref(r)).toBe("/orgs/o1/mote/m1");
    expect(resultHref({ ...r, orgKind: "privat" })).toBe("/privat/mote/m1");
    expect(resultHref({ ...r, kind: "import", id: "p1" })).toBe("/orgs/o1?flik=oversikt");
  });

  it("a decision with a moment or a transcript line opens the sheet there; Privat opens the recording", () => {
    expect(hitHref(r, r.hits[0])).toBe("/orgs/o1/mote/m1?moment=d1");
    expect(hitHref(r, r.hits[1])).toBe("/orgs/o1/mote/m1?at=290000");
    expect(hitHref({ ...r, orgKind: "privat" }, r.hits[1])).toBe("/privat/mote/m1");
    expect(hitHref(r, { ...r.hits[0], atMs: null })).toBe("/orgs/o1/mote/m1");
    expect(hitHref({ ...r, orgKind: "privat" }, r.hits[0])).toBe("/privat/mote/m1");
  });
});

describe("topSnippets", () => {
  it("best first across meetings, at most max", () => {
    const results = toResults([row(), row({ id: "m2", score: 2, hits: [{ source: "title", text: "Årsmöte", rank: 1 }] })]) as SearchResult[];
    expect(topSnippets(results, 2).map((s) => `${s.result.id}:${s.hit.source}`)).toEqual(["m2:title", "m1:decision"]);
    expect(topSnippets(results, 10)).toHaveLength(3);
  });
});
