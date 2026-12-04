import { describe, expect, it } from "vitest";
import type { FormatProfile } from "@/lib/formats/schema";
import { STYRELSEPROTOKOLL, TOM, VECKOMOTE } from "@/lib/formats/standard";
import { isAutoTemplateName, templateSummaries, templateSummary, type SummaryWords } from "./naming";

const SV: SummaryWords = { agenda: "Agenda", numbered: "numrerad", paragraph: "§-numrerad", fields: "Fält", tasks: "Att göra", signatures: "Underskrifter" };

describe("isAutoTemplateName", () => {
  it("the names the app gave: Ert format (N), the learned label, Mall (N)", () => {
    for (const name of ["Ert format", "Ert format 2", " ert  format 12 ", "Your format", "Ert format (inlärt 26 nov)", "Mall", "Mall 3"]) expect(isAutoTemplateName(name), name).toBe(true);
  });

  it("an org's own name never asks again", () => {
    for (const name of ["Mötesprotokoll", "Styrelsemöte", "Ert format för styrelsen", "Mallen", "Format 2", "Vårt format"]) expect(isAutoTemplateName(name), name).toBe(false);
  });
});

describe("templateSummary", () => {
  it("the agenda a meeting starts with and its numbering", () => {
    expect(templateSummary(VECKOMOTE, SV)).toBe("Agenda: Godkänn dagordning, Från förra veckan, Övrigt · numrerad");
    expect(templateSummary(TOM, SV)).toBe("Agenda: Övriga punkter");
    expect(templateSummary(STYRELSEPROTOKOLL, SV)).toBe("Agenda: Mötets öppnande, Val av mötesordförande, Val av mötessekreterare, Val av justerare … · §-numrerad");
  });
});

describe("templateSummaries", () => {
  // Two learned formats with the same title and agenda (the backfill's "Ert format" and "Ert format 2").
  const a: FormatProfile = { ...VECKOMOTE, kind: "learned" };
  const b: FormatProfile = { ...VECKOMOTE, kind: "learned", infoTable: ["Datum", "Plats"], signatures: ["Justerare"] };

  it("same agenda, different formats: each says what differs", () => {
    const [sa, sb] = templateSummaries([a, b], SV);
    expect(sa).not.toBe(sb);
    expect(sa).toBe("Agenda: Godkänn dagordning, Från förra veckan, Övrigt · numrerad · Fält: Datum, Tid, Närvarande, Sekreterare");
    expect(sb).toBe("Agenda: Godkänn dagordning, Från förra veckan, Övrigt · numrerad · Fält: Datum, Plats · Underskrifter: Justerare");
  });

  it("different agendas keep the short summary; equal formats read the same", () => {
    expect(templateSummaries([a, TOM], SV)).toEqual([templateSummary(a, SV), templateSummary(TOM, SV)]);
    const [x, y] = templateSummaries([a, { ...a }], SV);
    expect(x).toBe(y);
  });
});
