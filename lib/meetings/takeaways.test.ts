import { describe, expect, it } from "vitest";
import { importTitle, isCheckinTopic, isSummaryTopic, MAX_TAKEAWAYS, meetingCard, oneLine, pickTakeaways, shortTask, splitAttendees, type AiCardSource, type CardSource } from "./takeaways";

// Fictional data only.

const notes = (over: Partial<CardSource> = {}): CardSource => ({ notesTitle: "Styrelsemöte", decisions: [], tasks: [], attendees: [], ...over });
const ai = (over: Partial<AiCardSource> = {}): AiCardSource => ({
  gist: "Mötet gick igenom budgeten och bestämde lokal.",
  decisions: [],
  topics: [],
  talk: [],
  ...over,
});

describe("pickTakeaways", () => {
  it("decisions first, then (to fill up) tasks, short; never more than three", () => {
    const t = pickTakeaways(
      notes({
        decisions: ["Budgeten är 5 000 kr", "Hackathon i mars"],
        tasks: [{ text: "Boka lokalen", owner: "Anna" }, { text: "Skicka inbjudan" }],
      }),
    );
    expect(MAX_TAKEAWAYS).toBe(3);
    expect(t).toEqual([
      { kind: "decision", text: "Budgeten är 5 000 kr" },
      { kind: "decision", text: "Hackathon i mars" },
      { kind: "task", text: "Anna: Boka lokalen" },
    ]);
  });

  it("four decisions: the first three, no task", () => {
    const t = pickTakeaways(notes({ decisions: ["A", "B", "C", "D"], tasks: [{ text: "E" }] }));
    expect(t.map((x) => x.text)).toEqual(["A", "B", "C"]);
    expect(t.every((x) => x.kind === "decision")).toBe(true);
  });

  it("with the AI summary: its decisions, then the gist, then the topics' first points; the notes are not mixed in", () => {
    const t = pickTakeaways(
      notes({
        decisions: ["Notes-beslut som inte ska dubbleras"],
        tasks: [{ text: "Notes-uppgift" }],
        ai: ai({ decisions: ["Fast pris per månad"], topics: [{ name: "Kassan", bullets: ["", "SumUp kopplas in"] }, { name: "Lokal", bullets: [] }] }),
      }),
    );
    expect(t).toEqual([
      { kind: "decision", text: "Fast pris per månad" },
      { kind: "gist", text: "Mötet gick igenom budgeten och bestämde lokal." },
      { kind: "point", text: "SumUp kopplas in" },
    ]);
  });

  it("with the AI summary, its tasks only fill up when there are fewer than three outcomes", () => {
    const t = pickTakeaways(notes({ ai: ai({ decisions: ["Fast pris"], tasks: [{ text: "Skicka offerten", owner: "Erik Lund" }, { text: "Ring banken", owner: null }] }) }));
    expect(t).toEqual([
      { kind: "decision", text: "Fast pris" },
      { kind: "gist", text: "Mötet gick igenom budgeten och bestämde lokal." },
      { kind: "task", text: "Erik: Skicka offerten" },
    ]);
  });

  it("an AI summary with nothing in it falls back to the notes", () => {
    const t = pickTakeaways(notes({ decisions: ["Ett beslut"], ai: ai({ gist: " ", decisions: [], topics: [] }) }));
    expect(t).toEqual([{ kind: "decision", text: "Ett beslut" }]);
  });

  it("an import: decisions, then its own summary line, then reports, then tasks", () => {
    const t = pickTakeaways(notes({ decisions: ["Ny kassör: Erik"], summaryLine: "Året gick med vinst.", reports: ["Hemsidan är klar", "Bidraget beviljat"], tasks: [{ text: "X" }] }));
    expect(t).toEqual([
      { kind: "decision", text: "Ny kassör: Erik" },
      { kind: "gist", text: "Året gick med vinst." },
      { kind: "report", text: "Hemsidan är klar" },
    ]);
  });

  it("one line each, cut with …; empty and repeated lines are skipped", () => {
    const long = "ord ".repeat(60);
    const t = pickTakeaways(notes({ decisions: ["Vi kör\nhackathon", "vi kör hackathon.", "   ", long] }));
    expect(t[0]).toEqual({ kind: "decision", text: "Vi kör hackathon" });
    expect(t).toHaveLength(2);
    expect(t[1].text.length).toBeLessThanOrEqual(140);
    expect(t[1].text.endsWith("…")).toBe(true);
  });

  it("nothing at all: no takeaways", () => {
    expect(pickTakeaways(notes())).toEqual([]);
  });
});

describe("meetingCard", () => {
  it("title: the meeting's own title, the same with or without the AI summary; else null (the date)", () => {
    expect(meetingCard(notes({ ai: ai() })).title).toBe("Styrelsemöte");
    expect(meetingCard(notes()).title).toBe("Styrelsemöte");
    expect(meetingCard(notes({ notesTitle: null, ai: ai() })).title).toBeNull();
  });

  it("attendees: Närvarande first; the named speakers only when there is no Närvarande (and only with the AI summary)", () => {
    expect(meetingCard(notes({ attendees: ["Anna Berg, Erik Lund och Sara Holm"], ai: ai({ talk: [{ name: "Nils" }] }) })).attendees).toEqual(["Anna Berg", "Erik Lund", "Sara Holm"]);
    expect(meetingCard(notes({ ai: ai({ talk: [{ name: "Nils Ek" }, { name: "S1-speaker_0" }] }) })).attendees).toEqual(["Nils Ek"]);
    expect(meetingCard(notes()).attendees).toEqual([]);
  });
});

describe("shortTask", () => {
  it("the owner's first name, capitalised, then the task as written; never conjugated", () => {
    expect(shortTask("Boka lokalen före fredag", "Erik Lund")).toBe("Erik: Boka lokalen före fredag");
    // Never conjugated: "Göra" must not become "görar".
    expect(shortTask("Göra bokföringen och lägga undan momspengar", "viktor")).toBe("Viktor: Göra bokföringen och lägga undan momspengar");
    expect(shortTask("Skriva mejl till företagen", "Lars-Henrik")).toBe("Lars-Henrik: Skriva mejl till företagen");
    expect(shortTask("Boka lokalen", null)).toBe("Boka lokalen");
    expect(shortTask("SumUp-kontot", "Erik")).toBe("Erik: SumUp-kontot");
    expect(shortTask("Book the venue", "Erik Lund", "en")).toBe("Erik: Book the venue");
  });
});

describe("splitAttendees", () => {
  it("splits typed lists, drops a role in brackets, keeps each name once", () => {
    expect(splitAttendees(["Anna, Erik och Sara", "Nils (kassör)", "anna", "Kim & Lo; Mo/No and Po"])).toEqual(["Anna", "Erik", "Sara", "Nils", "Kim", "Lo", "Mo", "No", "Po"]);
  });
});

describe("importTitle", () => {
  it("subject and the first two topics; either alone; nothing → null", () => {
    expect(importTitle("Revelo", ["Budget", "SumUp", "Övrigt"], "och")).toBe("Revelo – budget och SumUp");
    expect(importTitle("Revelo", [], "och")).toBe("Revelo");
    expect(importTitle(null, ["Ekonomi", "Spelkväll"], "och")).toBe("Ekonomi och spelkväll");
    expect(importTitle(" ", [], "och")).toBeNull();
  });

  it("an import with a stored subject keeps it; fixed items and the Må-runda never name it", () => {
    const fixed = ["Godkänn dagordning", "Må-runda", "Från förra veckan", "Övrigt"];
    expect(importTitle("Revelo", fixed, "och")).toBe("Revelo");
    expect(importTitle(null, fixed, "och")).toBeNull();
    expect(importTitle(null, [...fixed, "Budget", "Vårfesten"], "och")).toBe("Budget och vårfesten");
  });

  it("a Må-runda topic from the AI summary is never a takeaway", () => {
    const card = meetingCard(notes({ ai: ai({ gist: "", topics: [{ name: "Må-runda", bullets: ["Alla mår bra"] }, { name: "Budget", bullets: ["Budgeten är klar"] }] }) }));
    expect(card.takeaways.map((t) => t.text)).toEqual(["Budgeten är klar"]);
    expect(isCheckinTopic("Må-runda")).toBe(true);
    expect(isCheckinTopic("Budget")).toBe(false);
  });
});

describe("helpers", () => {
  it("oneLine and isSummaryTopic", () => {
    expect(oneLine(42)).toBeNull();
    expect(oneLine(" a\tb ")).toBe("a b");
    expect(isSummaryTopic("Sammanfattning")).toBe(true);
    expect(isSummaryTopic("Summary of the year")).toBe(true);
    expect(isSummaryTopic("Ekonomi")).toBe(false);
    expect(isSummaryTopic(null)).toBe(false);
  });
});
