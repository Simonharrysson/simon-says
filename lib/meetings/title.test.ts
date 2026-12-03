import { describe, expect, it } from "vitest";
import { meetingCard } from "./takeaways";
import { agendaTitle, cleanMeetingTitle, meetingTitle } from "./title";

describe("cleanMeetingTitle", () => {
  it("keeps a short title as it is", () => {
    expect(cleanMeetingTitle("Budget och prova-på-kväll")).toBe("Budget och prova-på-kväll");
  });

  it("drops quotes, a trailing full stop and line breaks", () => {
    expect(cleanMeetingTitle('  "Budget och\nprova-på-kväll."  ')).toBe("Budget och prova-på-kväll");
    expect(cleanMeetingTitle("«Lokalen»")).toBe("Lokalen");
  });

  it("cuts a long answer at eight words and 80 characters", () => {
    expect(cleanMeetingTitle("ett två tre fyra fem sex sju åtta nio tio")).toBe("ett två tre fyra fem sex sju åtta");
    const long = cleanMeetingTitle("Supercalifragilisticexpialidocious ".repeat(3) + "x".repeat(60))!;
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith("…")).toBe(true);
  });

  it("is null for nothing", () => {
    expect(cleanMeetingTitle("")).toBeNull();
    expect(cleanMeetingTitle("  \"\" ")).toBeNull();
    expect(cleanMeetingTitle(undefined)).toBeNull();
    expect(cleanMeetingTitle(42)).toBeNull();
  });
});

describe("agendaTitle", () => {
  it("joins the first two topics in agenda order, leaving out procedure and follow-up", () => {
    const m = {
      agenda_labels: { "ag-10": "Övrigt", "ag-2": "Ekonomi", "ag-1": "Från förra veckan", "ag-3": "Spelkväll", "ag-0": "Mötets öppnande" },
      agenda_roles: { "ag-1": "followup", "ag-0": "procedural", "ag-10": "topic" } as const,
    };
    expect(agendaTitle(m, "och")).toBe("Ekonomi och spelkväll");
    expect(agendaTitle(m, "and")).toBe("Ekonomi and spelkväll");
  });

  it("keeps an abbreviation's capitals", () => {
    expect(agendaTitle({ agenda_labels: { "ag-1": "Budget", "ag-2": "IT-frågor" } }, "och")).toBe("Budget och IT-frågor");
  });

  it("falls back to the first topic when the pair would be cut", () => {
    const long = { agenda_labels: { "ag-1": "Genomgång av föreningens ekonomi inför hösten", "ag-2": "Planering av vårens prova-på-kväll för nya" } };
    expect(agendaTitle(long, "och")).toBe("Genomgång av föreningens ekonomi inför hösten");
  });

  it("is null without topics", () => {
    expect(agendaTitle({ agenda_labels: { "ag-1": "Godkänn dagordning" }, agenda_roles: { "ag-1": "procedural" } }, "och")).toBeNull();
    expect(agendaTitle({}, "och")).toBeNull();
  });
});

describe("meetingTitle", () => {
  const agenda = { agenda_labels: { "ag-1": "Ekonomi" } };

  it("a long calendar title is kept as the calendar has it", () => {
    const title = "Styrelsemöte med budget, lokalfrågan och planering av vårens aktiviteter";
    expect(meetingTitle({ calendar_event: { title } }, "och")).toBe(title);
  });

  it("the notes engine's title wins over the calendar event", () => {
    expect(meetingTitle({ title: "Budget", calendar_event: { title: "Styrelsemöte november" }, ...agenda }, "och")).toBe("Budget");
  });

  it("a recurring calendar name keeps each meeting's own descriptive notes title", () => {
    const lunch = { title: "Lunchmöte" };
    expect(meetingTitle({ title: "Rekrytering och intervjuplanering", calendar_event: lunch }, "och")).toBe("Rekrytering och intervjuplanering");
    expect(meetingTitle({ title: "Budget och lokalfrågan", calendar_event: lunch }, "och")).toBe("Budget och lokalfrågan");
  });

  it("an empty notes title falls to the calendar event (a meeting not yet notes-titled, the Nästa möte card)", () => {
    expect(meetingTitle({ title: "", calendar_event: { title: "Lunchmöte" }, ...agenda }, "och")).toBe("Lunchmöte");
    expect(meetingTitle({ title: null, calendar_event: { title: "Lunchmöte" } }, "och")).toBe("Lunchmöte");
  });

  it("then the agenda", () => {
    expect(meetingTitle({ title: null, calendar_event: { title: "" }, ...agenda }, "och")).toBe("Ekonomi");
    expect(meetingTitle({ title: null, ...agenda }, "och")).toBe("Ekonomi");
  });

  it("is null for an old meeting without any of them (the date is the main line)", () => {
    expect(meetingTitle({ title: null, calendar_event: null, agenda_labels: {} }, "och")).toBeNull();
  });
});

describe("cleanMeetingTitle cuts by code points", () => {
  it("never half an emoji at the 80-character cut", () => {
    // One word, so only the character cap applies: 79 emoji and "…", no lone surrogate.
    const t = cleanMeetingTitle("🎉".repeat(100))!;
    expect(Array.from(t)).toHaveLength(80);
    expect(t.endsWith("🎉…")).toBe(true);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(t)).toBe(false);
  });
});
