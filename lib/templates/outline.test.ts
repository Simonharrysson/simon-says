import { describe, expect, it } from "vitest";
import { htmlOutline, outlineFixedText, outlineStructure, textOutline } from "./outline";

// Fictional protocols only (a book club and a padel club that don't exist).

describe("htmlOutline (mammoth's HTML of a .docx)", () => {
  it("reads headings, paragraphs, nested lists and table rows; decodes entities; ignores attributes", () => {
    const html = [
      '<h1 class="x">Protokoll &amp; noter</h1>',
      "<p>Inledning <strong>fet</strong> text</p>",
      "<ol><li>Mötets öppnande</li><li>Ekonomi<ol><li>Kassan</li></ol></li></ol>",
      "<ul><li><p>Punkt</p></li></ul>",
      "<table><tr><td><p>Datum</p></td><td><p>3 mars</p></td></tr><tr><th>Plats</th><td>Biblioteket</td></tr></table>",
      '<p><img src="data:image/png;base64,AAAA" /> &lt;script&gt;alert(1)&lt;/script&gt; &#228;&#x00E5;</p>',
    ].join("");
    expect(htmlOutline(html)).toEqual([
      { type: "heading", level: 1, text: "Protokoll & noter" },
      { type: "para", text: "Inledning fet text" },
      { type: "item", depth: 0, ordered: true, text: "Mötets öppnande" },
      { type: "item", depth: 0, ordered: true, text: "Ekonomi" },
      { type: "item", depth: 1, ordered: true, text: "Kassan" },
      { type: "item", depth: 0, ordered: false, text: "Punkt" },
      { type: "row", cells: ["Datum", "3 mars"] },
      { type: "row", cells: ["Plats", "Biblioteket"] },
      // Text only: an escaped tag stays text, never markup.
      { type: "para", text: "<script>alert(1)</script> äå" },
    ]);
  });

  it("is bounded and tolerant of broken markup", () => {
    expect(htmlOutline("<p>öppen <li>utan lista</p></td></tr>")).toEqual([
      { type: "para", text: "öppen" },
      { type: "item", depth: 0, ordered: false, text: "utan lista" },
    ]);
    const huge = "<p>rad</p>".repeat(20_000);
    expect(htmlOutline(huge).length).toBeLessThanOrEqual(5000);
  });
});

describe("textOutline", () => {
  it("Markdown: headings, numbered and bulleted items (nested by indent), tables without the rule row", () => {
    const md = ["# Protokoll bokcirkeln", "", "| Fält | Värde |", "|---|---|", "| **Datum** | 3 mars |", "## Dagordning", "1. Mötets öppnande", "   - en detalj", "2. [Boken](https://x.test)", "Vanlig text."].join("\n");
    expect(textOutline(md, { md: true })).toEqual([
      { type: "heading", level: 1, text: "Protokoll bokcirkeln" },
      { type: "row", cells: ["Fält", "Värde"] },
      { type: "row", cells: ["Datum", "3 mars"] },
      { type: "heading", level: 2, text: "Dagordning" },
      { type: "item", depth: 0, ordered: true, text: "1. Mötets öppnande" },
      { type: "item", depth: 1, ordered: false, text: "en detalj" },
      { type: "item", depth: 0, ordered: true, text: "2. Boken" },
      { type: "para", text: "Vanlig text." },
    ]);
  });

  it("plain text: a short first line is the title, known section words are headings, typed numbers are items", () => {
    const txt = ["Protokoll styrelsemöte 2025-03-04", "Datum: 2025-03-04", "Dagordning", "§1 Mötets öppnande", "Ordföranden öppnade mötet.", "Att göra:", "- Kassör: skicka fakturan fre"].join("\n");
    expect(textOutline(txt, { md: false })).toEqual([
      { type: "heading", level: 1, text: "Protokoll styrelsemöte 2025-03-04" },
      { type: "para", text: "Datum: 2025-03-04" },
      { type: "heading", level: 2, text: "Dagordning" },
      { type: "item", depth: 0, ordered: true, text: "§1 Mötets öppnande" },
      { type: "para", text: "Ordföranden öppnade mötet." },
      { type: "heading", level: 2, text: "Att göra" },
      { type: "item", depth: 0, ordered: false, text: "Kassör: skicka fakturan fre" },
    ]);
  });
});

describe("outlineStructure (what the learn step sees)", () => {
  const PROTOCOL = [
    "Protokoll styrelsemöte – 2025-03-04",
    "Datum: 2025-03-04",
    "Tid: 18.00",
    "Närvarande: Elin Berglund, Tove Ek",
    "Dagordning",
    "§1 Mötets öppnande",
    "Ordföranden Elin öppnade mötet och hälsade alla välkomna.",
    "§2 Val av justerare",
    "Tove valdes.",
    "§3 Padelturneringen i april",
    "Beslut: Vi bokar banorna.",
    "§4 Elins förslag om tröjor",
    "§5 Övrigt",
    "Inget.",
    "Att göra:",
    "- Kassör: betala banorna fre",
    "- Sekreterare: skicka protokollet",
    "Underskrifter",
    "Justerare: ____",
  ].join("\n");

  it("keeps the layout: title without the date, info fields, the heading, items with their numbering, task counts", () => {
    const s = outlineStructure(textOutline(PROTOCOL, { md: false }), { names: new Set(["elin", "tove"]) });
    expect(s.title).toBe("Protokoll styrelsemöte");
    expect(s.tableLabels).toEqual(["Datum", "Tid", "Närvarande"]);
    expect(s.headings.map((h) => h.text)).toEqual(["Dagordning", "Att göra", "Underskrifter"]);
    expect(s.numbering).toBe("paragraph");
    // A label holding one of the org's names never leaves ("Elins förslag om tröjor").
    // One-off topics never leave the file either ("Padelturneringen i april"): standing structure only.
    expect(s.topItems).toEqual(["Mötets öppnande", "Val av justerare", "Övrigt"]);
    expect(s.nestedCounts).toEqual([1, 1, 1]);
    expect(s.taskLines).toEqual({ total: 2, withDate: 1, withOwner: 2 });
    expect(s.linePrefixes.map((p) => p.prefix)).toEqual(expect.arrayContaining(["Beslut", "Kassör", "Sekreterare"]));
  });

  it("never lets body text, names or values out", () => {
    const s = outlineStructure(textOutline(PROTOCOL, { md: false }), { names: new Set(["elin", "tove"]) });
    const sent = JSON.stringify(s);
    for (const secret of ["Elin", "Tove", "välkomna", "bokar banorna", "2025", "18.00", "betala", "Inget", "Padel", "tröjor"]) expect(sent).not.toContain(secret);
  });

  it("an agenda list and the same items as sections count once, their lines added up", () => {
    const html = [
      "<h1>Protokoll bokcirkeln</h1>",
      "<table><tr><td>Datum</td><td>3 mars</td></tr><tr><td>Plats</td><td>Biblioteket</td></tr></table>",
      "<h2>Dagordning</h2>",
      "<ol><li>Mötets öppnande</li><li>Ekonomi</li><li>Övrigt</li></ol>",
      "<h2>1. Mötets öppnande</h2><p>Öppnat.</p>",
      "<h2>2. Ekonomi</h2><p>En rad.</p><p>En till.</p>",
      "<h2>3. Övrigt</h2>",
    ].join("");
    const s = outlineStructure(htmlOutline(html));
    expect(s.title).toBe("Protokoll bokcirkeln");
    expect(s.tableLabels).toEqual(["Datum", "Plats"]);
    expect(s.topItems).toEqual(["Mötets öppnande", "Ekonomi", "Övrigt"]);
    expect(s.nestedCounts).toEqual([1, 2, 0]);
    expect(s.numbering).toBe("numbered");
    // Numbered section headings are items, not headings.
    expect(s.headings.map((h) => h.text)).toEqual(["Dagordning"]);
  });

  it("bullets under an agenda heading are the items when nothing is numbered", () => {
    const s = outlineStructure(textOutline(["# Veckomöte", "## Agenda", "- Rapporter", "- Nästa möte", "- Sommarfesten", "## Anteckningar", "- inte en punkt"].join("\n"), { md: true }));
    expect(s.topItems).toEqual(["Rapporter", "Nästa möte"]);
    expect(s.numbering).toBe("none");
  });

  it("a Title Case title is kept (as the Google Docs path keeps it); one holding a member's name is not", () => {
    expect(outlineStructure(textOutline("# Board Meeting Notes – 4 March\n1. Opening", { md: true })).title).toBe("Board Meeting Notes – March");
    expect(outlineStructure(textOutline("Protokoll – styrelsemöte\n§1 Öppnande", { md: false })).title).toBe("Protokoll – styrelsemöte");
    expect(outlineStructure(textOutline("# Mios anteckningar\n1. Läget", { md: true }), { names: new Set(["mio"]) }).title).toBeNull();
  });

  it("a hostile line (100 000 brackets, stars or hashes) is cut before any pattern runs: fast, bounded", () => {
    for (const ch of ["[", "*", "#", "|", "!["]) {
      const line = ch.repeat(100_000);
      const started = performance.now();
      const nodes = textOutline(`${line}\n${line}(`, { md: true });
      outlineStructure(nodes);
      expect(performance.now() - started, ch).toBeLessThan(500);
      for (const n of nodes) expect(n.type === "row" ? n.cells.join("").length : n.text.length).toBeLessThanOrEqual(400);
    }
    const html = `<p>${"&amp;".repeat(50_000)}</p><td>${"x".repeat(100_000)}`;
    const started = performance.now();
    expect(htmlOutline(html)[0]).toMatchObject({ type: "para" });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("a file with nothing structural gives an empty structure", () => {
    const s = outlineStructure(textOutline("Det här är bara en lång mening om ingenting som pågår, utan rubriker.", { md: false }));
    expect(s).toMatchObject({ title: null, headings: [], topItems: [], tableLabels: [] });
  });
});

describe("outlineFixedText (the org's own wording, kept in every meeting)", () => {
  const FILE = [
    "Protokoll styrelsemöte",
    "Protokoll fört vid ordinarie styrelsemöte i Padelklubben Norr.",
    "Mötet hölls hos Elin den 4 mars.",
    "Datum: 2025-03-04",
    "§1 Mötets öppnande",
    "Ordföranden Elin öppnade mötet.",
    "§2 Övrigt",
    "Inget.",
    "Sekreterare: skicka protokollet till alla",
    "Protokollet justeras vid nästa ordinarie möte.",
    "Stockholm 2025-03-05",
    "Ordförande: ____________",
    "Justerare ..........",
    "Vid protokollet: Tove Ek",
  ].join("\n");

  it("keeps standing lines and signature roles; drops content, dates, names and task lines", () => {
    const f = outlineFixedText(textOutline(FILE, { md: false }), { names: new Set(["elin", "tove"]) });
    expect(f.intro).toEqual(["Protokoll fört vid ordinarie styrelsemöte i Padelklubben Norr."]);
    expect(f.outro).toEqual(["Protokollet justeras vid nästa ordinarie möte."]);
    expect(f.signatures).toEqual(["Ordförande", "Justerare", "Vid protokollet"]);
    const kept = JSON.stringify(f);
    for (const gone of ["Elin", "Tove", "Inget", "2025", "Stockholm", "skicka"]) expect(kept).not.toContain(gone);
  });

  it("Markdown: a signature blank survives (emphasis underscores don't)", () => {
    const f = outlineFixedText(textOutline("# Protokoll\n1. Övrigt\n\n__Protokollet__ justeras vid nästa möte.\nJusterare: ________", { md: true }));
    expect(f).toEqual({ intro: [], outro: ["Protokollet justeras vid nästa möte."], signatures: ["Justerare"] });
  });

  it("a protocol without standing wording has no fixed text", () => {
    expect(outlineFixedText(textOutline("# Veckomöte\n1. Rapporter\nVi pratade om sommaren.", { md: true }))).toEqual({ intro: [], outro: [], signatures: [] });
  });
});
