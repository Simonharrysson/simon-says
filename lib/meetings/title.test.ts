import { describe, expect, it } from "vitest";
import { meetingCard } from "./takeaways";
import { agendaTitle, cleanMeetingTitle, isRealTopic, meetingTitle } from "./title";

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

  it("is null when only fixed items and a Må-runda are on the agenda, even without stored roles", () => {
    const fixedOnly = {
      agenda_labels: {
        "ag-1": "Godkänn dagordning",
        "ag-2": "Må-runda",
        "ag-3": "Mötets öppnande",
        "ag-4": "Val av justerare",
        "ag-5": "Från förra veckan",
        "ag-6": "Nästa möte",
        "ag-7": "Övrigt?",
        "ag-8": "Incheckning",
      },
    };
    expect(agendaTitle(fixedOnly, "och")).toBeNull();
    // A role that says "topic" does not make a fixed item's label a title.
    expect(agendaTitle({ agenda_labels: { "ag-1": "Godkänn dagordning", "ag-2": "Må-runda" }, agenda_roles: { "ag-1": "topic", "ag-2": "topic" } }, "och")).toBeNull();
  });

  it("skips fixed items and the Må-runda to the first real topics", () => {
    const m = { agenda_labels: { "ag-1": "Godkänn dagordning", "ag-2": "Må-runda och introduktion", "ag-3": "Budget", "ag-4": "Övrigt", "ag-5": "Vårfesten" } };
    expect(agendaTitle(m, "och")).toBe("Budget och vårfesten");
  });
});

describe("isRealTopic", () => {
  it("passes topics, never fixed items, the catch-all or a check-in", () => {
    for (const label of ["Budget", "Vårfesten", "IT-frågor"]) expect(isRealTopic(label)).toBe(true);
    for (const label of ["Godkänn dagordning", "Godkännande av dagordningen", "Mötets öppnande", "Mötets avslutande", "Avslutning", "Val av justerare", "Val av sekreterare", "Föregående protokoll", "Från förra veckan", "Övrigt", "Övriga frågor", "Övriga punkter", "Nästa möte", "Må-runda", "Check-in", "Any other business", " ", null])
      expect(isRealTopic(label)).toBe(false);
  });

  it("matches a formality only as the whole label, after numbering and punctuation", () => {
    expect(isRealTopic("3. Val av justerare:")).toBe(false);
    expect(isRealTopic("§ 1 Godkänn dagordning.")).toBe(false);
    expect(isRealTopic("Övrigt?")).toBe(false);
    // Topics that only contain those words stay.
    expect(isRealTopic("Uppföljning från senaste möte och rekrytering")).toBe(true);
    expect(isRealTopic("Val av ny kassör")).toBe(true);
    expect(isRealTopic("Godkänna budgeten för våren")).toBe(true);
  });

  it("a topic that contains a formality's words names the meeting", () => {
    expect(agendaTitle({ agenda_labels: { "ag-1": "Godkänn dagordning", "ag-2": "Uppföljning från senaste möte och rekrytering" } }, "och")).toBe(
      "Uppföljning från senaste möte och rekrytering",
    );
    expect(agendaTitle({ agenda_labels: { "ag-1": "Mötets öppnande", "ag-2": "Val av ny kassör" } }, "och")).toBe("Val av ny kassör");
  });
});

describe("meetingTitle", () => {
  const agenda = { agenda_labels: { "ag-1": "Ekonomi" } };

  it("a meeting with only fixed items and a Må-runda has no title (the date shows)", () => {
    expect(meetingTitle({ agenda_labels: { "ag-1": "Godkänn dagordning", "ag-2": "Må-runda" } }, "och")).toBeNull();
  });

  it("never shows a stored title about the Må-runda", () => {
    expect(meetingTitle({ title: "Må-runda", ...agenda }, "och")).toBe("Ekonomi");
  });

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
