import { describe, expect, it } from "vitest";
import { FormatProfileSchema, parseProfile } from "./schema";
import { ARSMOTE, ENKEL, FORMAT_NAMES, STANDARD, STYRELSEPROTOKOLL, TOM, VECKOMOTE } from "./standard";
import { skeletonBlocks } from "./skeleton";
import { forceLearned } from "./learn";
import { previewBlocks } from "@/lib/meetings/start-preview";

describe("standard formats", () => {
  it.each([
    ["VECKOMOTE", VECKOMOTE],
    ["STYRELSEPROTOKOLL", STYRELSEPROTOKOLL],
    ["ENKEL", ENKEL],
    ["TOM", TOM],
  ])("%s passes the schema", (_n, p) => {
    expect(FormatProfileSchema.safeParse(p).success).toBe(true);
    expect(parseProfile(JSON.parse(JSON.stringify(p)))).toEqual(p);
  });

  it("STANDARD maps kinds to the constants, with names", () => {
    expect(STANDARD).toEqual({ veckomote: VECKOMOTE, styrelseprotokoll: STYRELSEPROTOKOLL, enkel: ENKEL, arsmote: ARSMOTE, tom: TOM });
    expect(FORMAT_NAMES.learned).toBe("Ert format");
    expect(FORMAT_NAMES.tom).toBe("Tom");
    expect(FORMAT_NAMES.arsmote).toBe("Årsmöte");
  });

  it("Årsmöte is a valid profile with the design's standard agenda, § numbered, no Från förra veckan", () => {
    expect(parseProfile(ARSMOTE)).toEqual(ARSMOTE);
    expect(ARSMOTE.fixedAgendaItems.some((i) => i.role === "followup")).toBe(false);
    const items = skeletonBlocks(ARSMOTE).filter((b) => b.type === "item").map((b) => (b as { text: string }).text);
    expect(items[0]).toBe("§1 Mötets öppnande");
    expect(items).toContain("§5 Fråga om mötet är stadgeenligt utlyst");
    // Its own "Övriga frågor" is the one catch-all (no "Övriga punkter" beside it).
    expect(items).not.toContain("§12 Övriga punkter");
    expect(items.at(-2)).toBe("§12 Övriga frågor");
    expect(items.at(-1)).toBe("§13 Mötets avslutande");
  });

  it("Styrelseprotokoll is complete: 8 fixed items, § numbering, prefix and tone set", () => {
    expect(STYRELSEPROTOKOLL.fixedAgendaItems).toHaveLength(8);
    expect(STYRELSEPROTOKOLL.numbering).toBe("paragraph");
    expect(STYRELSEPROTOKOLL.decisionPrefix).toBe("Beslut:");
    expect(STYRELSEPROTOKOLL.taskStyle).toBe("role-first");
    expect(STYRELSEPROTOKOLL.tone).toBe("full-sentences");
    expect(STYRELSEPROTOKOLL.requiredItems).toEqual([]);
  });

  it("Styrelseprotokoll: Föregående protokoll is an 'other' item (R-C1), so the format has no followup item", () => {
    expect(STYRELSEPROTOKOLL.fixedAgendaItems.find((i) => i.key === "previous")).toEqual({
      key: "previous",
      label: "Föregående protokoll",
      role: "other",
    });
    expect(STYRELSEPROTOKOLL.fixedAgendaItems.some((i) => i.role === "followup")).toBe(false);
    // Veckomöte keeps its Från förra veckan.
    expect(VECKOMOTE.fixedAgendaItems.find((i) => i.key === "followup")?.role).toBe("followup");
  });
});

describe("FormatProfileSchema", () => {
  const withItems = (fixedAgendaItems: unknown[]) => ({ ...VECKOMOTE, fixedAgendaItems });

  it("drops the Må-runda from a profile saved before its removal (Simon, 2026-12): never in an agenda or preview again", () => {
    const legacy = {
      ...VECKOMOTE,
      kind: "learned",
      hideCheckin: true,
      fixedAgendaItems: [
        { key: "approve", label: "Godkänn dagordning", role: "procedural" },
        { key: "checkin", label: "Må-runda", role: "checkin" },
        { key: "mood", label: "2. Måenderunda", role: "procedural" },
        { key: "inch", label: "Incheckning", role: "other" },
        { key: "followup", label: "Från förra veckan", role: "followup" },
        { key: "other", label: "Övrigt", role: "other", position: "last" },
      ],
      requiredItems: ["Check-in", "Val av justerare"],
    };
    const p = parseProfile(JSON.parse(JSON.stringify(legacy)));
    expect(p).not.toBeNull();
    expect(p!.fixedAgendaItems.map((i) => i.label)).toEqual(["Godkänn dagordning", "Från förra veckan", "Övrigt"]);
    expect(p!.requiredItems).toEqual(["Val av justerare"]);
    expect("hideCheckin" in p!).toBe(false);
    // The page a template makes, and the start preview, never show one.
    const lines = previewBlocks({ profile: p!, date: "2026-12-03" }).map((b) => ("text" in b ? b.text : ""));
    expect(lines.some((l) => /må-?runda|måenderunda|incheckning|check-in/i.test(l))).toBe(false);
    // A learned answer that proposes one (the learn step) is saved without it.
    const learned = forceLearned({ ...legacy, fixedAgendaItems: [{ key: "mr", label: "Må-runda", role: "procedural", position: null }] });
    expect(learned!.fixedAgendaItems).toEqual([]);
  });

  it("keeps items that only look alike (a check of the budget is not a check-in)", () => {
    const p = parseProfile(withItems([{ key: "eko", label: "Ekonomi: checka budgeten", role: "other" }, { key: "mal", label: "Mål för året", role: "topic" }]));
    expect(p!.fixedAgendaItems).toHaveLength(2);
  });

  it("rejects two followup items and duplicate keys", () => {
    expect(
      FormatProfileSchema.safeParse(
        withItems([
          { key: "a", label: "X", role: "followup" },
          { key: "b", label: "Y", role: "followup" },
        ]),
      ).success,
    ).toBe(false);
    expect(
      FormatProfileSchema.safeParse(
        withItems([
          { key: "a", label: "X", role: "topic" },
          { key: "a", label: "Y", role: "topic" },
        ]),
      ).success,
    ).toBe(false);
  });

  it("rejects an 81-character label and accepts 80", () => {
    expect(FormatProfileSchema.safeParse({ ...VECKOMOTE, title: "x".repeat(81) }).success).toBe(false);
    expect(FormatProfileSchema.safeParse({ ...VECKOMOTE, title: "x".repeat(80) }).success).toBe(true);
  });

  it("enforces the list limits", () => {
    expect(FormatProfileSchema.safeParse({ ...VECKOMOTE, infoTable: Array(9).fill("Datum") }).success).toBe(false);
    expect(FormatProfileSchema.safeParse({ ...VECKOMOTE, requiredItems: Array(16).fill("X") }).success).toBe(false);
    const many = Array.from({ length: 21 }, (_, i) => ({ key: `k${i}`, label: "X", role: "topic" }));
    expect(FormatProfileSchema.safeParse(withItems(many)).success).toBe(false);
  });

  it("parseProfile returns null for junk", () => {
    expect(parseProfile({})).toBeNull();
    expect(parseProfile(null)).toBeNull();
  });
});

describe("formatLabel (final review R3-I2)", () => {
  it("names standard, learned and custom versions", async () => {
    const { formatLabel } = await import("./standard");
    const at = "2026-11-25T10:00:00Z";
    expect(formatLabel({ kind: "styrelseprotokoll", createdAt: at, custom: false, requiredCount: 0 })).toBe("Styrelseprotokoll");
    expect(formatLabel({ kind: "styrelseprotokoll", createdAt: at, custom: true, requiredCount: 3 })).toBe("Styrelseprotokoll med stadgarnas punkter (2026-11-25)");
    expect(formatLabel({ kind: "veckomote", createdAt: at, custom: true, requiredCount: 0 })).toBe("Veckomöte, anpassat (2026-11-25)");
    expect(formatLabel({ kind: "learned", createdAt: at, custom: true, requiredCount: 0 })).toBe("Ert format (inlärt 25 nov)");
    expect(formatLabel({ kind: "learned", createdAt: at, custom: true, requiredCount: 0, name: "Styrelsen 2026" })).toBe("Styrelsen 2026");
  });
});

describe("format name (optional)", () => {
  it("round-trips through the editor and is left out when empty", async () => {
    const { profileToEditor, editorToProfile } = await import("./editor");
    const { VECKOMOTE } = await import("./standard");
    const s = profileToEditor({ ...VECKOMOTE, name: "Styrelsen 2026" });
    const r = editorToProfile(s);
    expect(r.ok && r.profile.name).toBe("Styrelsen 2026");
    const r2 = editorToProfile({ ...s, name: "  " });
    expect(r2.ok && "name" in r2.profile).toBe(false);
  });
});
