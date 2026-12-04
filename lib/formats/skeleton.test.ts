import { describe, expect, it } from "vitest";
import { ENKEL, STYRELSEPROTOKOLL, TOM, VECKOMOTE } from "./standard";
import { isOtherLabel, isOtherPoint, mergeRequiredItems, OTHER_TOPICS, rolesFromSkeleton, skeletonBlocks, skeletonOutline, type SkeletonBlock } from "./skeleton";

const texts = (blocks: SkeletonBlock[], type: string) =>
  blocks.filter((b): b is Extract<SkeletonBlock, { text: string }> => b.type === type).map((b) => b.text);

describe("skeletonBlocks", () => {
  it("Veckomöte: title, empty info table, agenda, its fixed items (its own Övrigt, no Övriga punkter), both sections", () => {
    const blocks = skeletonBlocks(VECKOMOTE);
    expect(blocks[0]).toEqual({ type: "title", text: "Mötesprotokoll" });
    expect(blocks[1]).toEqual({
      type: "table",
      rows: [
        ["Datum", ""],
        ["Tid", ""],
        ["Närvarande", ""],
        ["Sekreterare", ""],
      ],
    });
    expect(blocks[2]).toEqual({ type: "heading", text: "Agenda" });
    // One catch-all per agenda: the format's own "Övrigt", no "Övriga punkter" beside it.
    expect(texts(blocks, "item")).toEqual(["Godkänn dagordning", "Från förra veckan", "Övrigt"]);
    expect(texts(blocks, "heading")).toEqual(["Agenda", "Vad ska vi göra till nästa gång?", "Anteckningar"]);
    expect(texts(blocks, "para")).toEqual([]);
    // Doc order: items, then the two sections last.
    expect(blocks.slice(-2)).toEqual([
      { type: "heading", text: "Vad ska vi göra till nästa gång?" },
      { type: "heading", text: "Anteckningar" },
    ]);
  });

  it("Styrelseprotokoll: §-numbered items and three signature lines at the end", () => {
    const blocks = skeletonBlocks(STYRELSEPROTOKOLL);
    const items = texts(blocks, "item");
    expect(items[0]).toBe("§1 Mötets öppnande");
    expect(items).toHaveLength(8);
    expect(items.slice(-3)).toEqual(["§6 Föregående protokoll", "§7 Övriga frågor", "§8 Mötets avslutande"]);
    expect(blocks.slice(-3)).toEqual([
      { type: "para", text: "Mötesordförande: ____________________" },
      { type: "para", text: "Mötessekreterare: ____________________" },
      { type: "para", text: "Justerare: ____________________" },
    ]);
    expect(texts(blocks, "heading")).toEqual(["Dagordning", "Att göra"]);
  });

  it("opts.items replaces the item list (with sub-items); opts.filled pre-fills table values", () => {
    const blocks = skeletonBlocks(VECKOMOTE, {
      items: [{ label: "Ekonomi" }, { label: "Kommande event", sub: ["Sommarfest", "Workshop"] }],
      filled: { Datum: "2026-11-25", Sekreterare: "Elin Berglund" },
    });
    expect(blocks.filter((b) => b.type === "item" || b.type === "subitem")).toEqual([
      { type: "item", text: "Ekonomi" },
      { type: "item", text: "Kommande event" },
      { type: "subitem", text: "Sommarfest" },
      { type: "subitem", text: "Workshop" },
    ]);
    expect(blocks[1]).toEqual({
      type: "table",
      rows: [
        ["Datum", "2026-11-25"],
        ["Tid", ""],
        ["Närvarande", ""],
        ["Sekreterare", "Elin Berglund"],
      ],
    });
  });

  it("a profile without a table or agenda heading still gets an agenda heading", () => {
    const blocks = skeletonBlocks(ENKEL);
    expect(blocks.some((b) => b.type === "table")).toBe(false);
    expect(blocks[1]).toEqual({ type: "heading", text: "Agenda" });
    expect(texts(blocks, "item")).toEqual(["Övriga punkter"]);
  });
});

describe("rolesFromSkeleton", () => {
  it("maps ag-<n> in skeleton order to the fixed roles, Övriga punkter → topic (only without a catch-all of the format's own)", () => {
    expect(rolesFromSkeleton(VECKOMOTE)).toEqual({
      "ag-1": "procedural",
      "ag-2": "followup",
      "ag-3": "other",
    });
    const styrelse = rolesFromSkeleton(STYRELSEPROTOKOLL);
    expect(Object.keys(styrelse)).toHaveLength(8);
    expect(styrelse["ag-6"]).toBe("other");
    expect(styrelse["ag-7"]).toBe("other");
    expect(styrelse["ag-8"]).toBe("procedural");
    expect(rolesFromSkeleton(TOM)).toEqual({ "ag-1": "topic" });
  });
});

describe("mergeRequiredItems (stadgar, Phase C)", () => {
  const withRequired = { ...STYRELSEPROTOKOLL, requiredItems: ["Val av justerare", "Fråga om mötets behöriga utlysande"] };

  it("adds only the required item no fixed label names, as procedural, after the last non-last procedural item", () => {
    const merged = mergeRequiredItems(withRequired);
    expect(merged).toHaveLength(STYRELSEPROTOKOLL.fixedAgendaItems.length + 1);
    const labels = merged.map((i) => i.label);
    expect(labels.filter((l) => l === "Val av justerare")).toHaveLength(1);
    const added = merged.find((i) => i.label === "Fråga om mötets behöriga utlysande")!;
    expect(added).toEqual({ key: "req-1", label: "Fråga om mötets behöriga utlysande", role: "procedural" });
    // After "Val av justerare" and the rest of the opening procedure, before the follow-up.
    const at = labels.indexOf(added.label);
    expect(at).toBeGreaterThan(labels.indexOf("Val av justerare"));
    expect(labels[at - 1]).toBe("Godkännande av dagordning");
    expect(labels[at + 1]).toBe("Föregående protokoll");
  });

  it("matches labels loosely (case, §, colon, whole-word containment) but never by synonym", () => {
    const loose = { ...STYRELSEPROTOKOLL, requiredItems: ["§4 val av JUSTERARE:", "Val av justerare och rösträknare", "Val av kassör"] };
    expect(mergeRequiredItems(loose).map((i) => i.label)).toContain("Val av kassör");
    expect(mergeRequiredItems(loose)).toHaveLength(STYRELSEPROTOKOLL.fixedAgendaItems.length + 1);
    // "Val av justerare" is not "Val av mötesordförande"; "mötets" alone is no match either.
    const veck = { ...VECKOMOTE, requiredItems: ["Val av justerare", "Mötets öppnande"] };
    expect(mergeRequiredItems(veck).map((i) => i.label)).toEqual([
      "Godkänn dagordning",
      "Val av justerare",
      "Mötets öppnande",
      "Från förra veckan",
      "Övrigt",
    ]);
  });

  it("no required items: the fixed items unchanged; a profile without procedural items gets them first", () => {
    expect(mergeRequiredItems(STYRELSEPROTOKOLL)).toEqual(STYRELSEPROTOKOLL.fixedAgendaItems);
    expect(mergeRequiredItems({ ...ENKEL, requiredItems: ["Val av justerare"] })).toEqual([
      { key: "req-1", label: "Val av justerare", role: "procedural" },
    ]);
  });

  it("skeletonBlocks numbers the merged items §1..§9, signatures last; rolesFromSkeleton shifts with them", () => {
    const blocks = skeletonBlocks(withRequired);
    const items = texts(blocks, "item");
    expect(items).toEqual([
      "§1 Mötets öppnande",
      "§2 Val av mötesordförande",
      "§3 Val av mötessekreterare",
      "§4 Val av justerare",
      "§5 Godkännande av dagordning",
      "§6 Fråga om mötets behöriga utlysande",
      "§7 Föregående protokoll",
      "§8 Övriga frågor",
      "§9 Mötets avslutande",
    ]);
    expect(blocks.slice(-3).map((b) => b.type)).toEqual(["para", "para", "para"]);
    expect(blocks.at(-1)).toEqual({ type: "para", text: "Justerare: ____________________" });
    const roles = rolesFromSkeleton(withRequired);
    expect(Object.keys(roles)).toHaveLength(9);
    expect(roles["ag-6"]).toBe("procedural");
    expect(roles["ag-7"]).toBe("other");
    expect(roles["ag-8"]).toBe("other");
    expect(roles["ag-9"]).toBe("procedural");
  });
});

describe("one catch-all per agenda", () => {
  it("names the catch-all by its whole label only, numbers and colons ignored", () => {
    for (const label of ["Övrigt", "övriga frågor", "§9 Övriga punkter", "4. Övriga ärenden:", "Other business", "AOB"]) expect(isOtherLabel(label), label).toBe(true);
    for (const label of ["Övriga rapporter", "Övrigt om ekonomin", "Föregående protokoll", "Others' reports", ""]) expect(isOtherLabel(label), label).toBe(false);
  });

  it("a format's own catch-all: its label, or role other kept last or keyed other; not every role other", () => {
    expect(isOtherPoint({ key: "other", label: "Övrigt", role: "other", position: "last" })).toBe(true);
    expect(isOtherPoint({ key: "misc", label: "Övriga frågor", role: "topic" })).toBe(true);
    expect(isOtherPoint({ key: "x", label: "Sista punkten", role: "other", position: "last" })).toBe(true);
    expect(isOtherPoint({ key: "previous", label: "Föregående protokoll", role: "other" })).toBe(false);
    expect(isOtherPoint({ key: "previous", label: "Föregående protokoll", role: "other" }, "styrelseprotokoll")).toBe(false);
    // In a learned format role "other" is the catch-all (the learn step's rule), whatever it is called.
    expect(isOtherPoint({ key: "misc", label: "Varia", role: "other" }, "learned")).toBe(true);
  });

  it("no Övriga punkter beside a format's own Övrigt; a format without one still gets it", () => {
    expect(skeletonOutline(VECKOMOTE).map((i) => i.label)).toEqual(["Godkänn dagordning", "Från förra veckan", "Övrigt"]);
    expect(skeletonOutline(TOM).map((i) => i.label)).toEqual([OTHER_TOPICS]);
    const custom = {
      ...STYRELSEPROTOKOLL,
      fixedAgendaItems: [
        { key: "open", label: "Mötets öppnande", role: "procedural" as const },
        { key: "previous", label: "Föregående protokoll", role: "other" as const },
      ],
    };
    // In a standard format "Föregående protokoll" (role other) is no catch-all: Övriga punkter stays.
    expect(skeletonOutline(custom).map((i) => i.label)).toEqual(["Mötets öppnande", "Föregående protokoll", OTHER_TOPICS]);
    // A learned "Varia" (role other): its catch-all, no Övriga punkter.
    const varia = { ...VECKOMOTE, kind: "learned" as const, fixedAgendaItems: [{ key: "open", label: "Öppning", role: "procedural" as const }, { key: "misc", label: "Varia", role: "other" as const }] };
    expect(skeletonOutline(varia).map((i) => i.label)).toEqual(["Öppning", "Varia"]);
  });

  it("the format's own catch-all, not kept last, takes Övriga punkter's place: after every other item", () => {
    const learned = {
      ...VECKOMOTE,
      kind: "learned" as const,
      fixedAgendaItems: [
        { key: "open", label: "Mötets öppnande", role: "procedural" as const },
        { key: "aob", label: "Övriga frågor", role: "topic" as const },
        { key: "report", label: "Rapporter", role: "topic" as const },
        { key: "goal-1", label: "Mål: Ny lokal", role: "topic" as const },
        { key: "close", label: "Mötets avslutande", role: "procedural" as const, position: "last" as const },
      ],
    };
    expect(skeletonOutline(learned).map((i) => i.label)).toEqual(["Mötets öppnande", "Rapporter", "Mål: Ny lokal", "Övriga frågor", "Mötets avslutande"]);
  });
});
