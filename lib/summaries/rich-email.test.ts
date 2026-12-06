import { describe, expect, it } from "vitest";
import { fixturePeople, fixtureSummary } from "./__fixtures__/rich-summary";
import { groupTasks, renderRichSummaryEmail, type RichEmailInput } from "./rich-email";
import { renderForRecipient } from "./send";
import type { SummaryItem } from "./content";

const base: RichEmailInput = {
  locale: "sv",
  orgName: "Exempelföreningen",
  startedAt: "2026-11-24T17:05:00Z",
  meetingTitle: "Styrelsemöte – budget och lokal",
  summary: fixtureSummary,
  recipient: { id: "p-anna" },
  people: fixturePeople,
  docHref: "https://docs.google.com/document/d/abc/edit",
  meetingHref: "https://app.test/orgs/o1/mote/m1",
  accessNote: null,
  settingsHref: null,
  unsubscribeHref: "https://app.test/mejl?t=tok&k=meeting_summary",
};

/** Index of each needle in the haystack, failing when one is missing. */
const at = (hay: string, needles: string[]) =>
  needles.map((n) => {
    const i = hay.indexOf(n);
    expect(i, `missing: ${n}`).toBeGreaterThanOrEqual(0);
    return i;
  });

describe("structured summary e-mail (0085)", () => {
  it("HTML has the sections in Pocket AI order", () => {
    const { html: page } = renderRichSummaryEmail(base);
    // The card only (the <title> and the inbox preview come before it).
    const html = page.slice(page.indexOf("<h1"));
    const pos = at(html, [
      // The meeting's own title, never the AI summary's (one meeting, one title).
      ">Styrelsemöte – budget och lokal</h1>",
      "Exempelföreningen · tisdag 24 november · 42 min",
      "Styrelsen beslutade om budgeten",
      ">Diskussion<",
      "Budget 2027",
      ">Beslut<",
      ">Att göra<",
      ">Öppna frågor<",
      ">Taltid<",
      ">Protokollet<",
      ">Mötet i Simon Says<",
    ]);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    // A topic heading is its name alone: no "· N min", even when the summary has minutes (Simon, 2026-12).
    expect(html).toMatch(/>Budget 2027<\/p>/);
    expect(html).not.toMatch(/&middot; 1[14] min/);
    expect(html).not.toMatch(/Ny lokal <span/);
  });

  it("0090: a task whose owner said it themselves says so", () => {
    const summary = { ...fixtureSummary, tasks: [{ owner: "Erik Lund", text: "Boka lokalen", due: "fredag", ownerSaid: true as const }, { owner: "Sara Holm", text: "Fixa fika", due: null }] };
    const { text, html } = renderRichSummaryEmail({ ...base, summary });
    expect(text).toContain("Erik Lund\n- Boka lokalen (fredag) (sa det själv)\nSara Holm\n- Fixa fika\n");
    expect(html).toContain("Boka lokalen (fredag) (sa det själv)");
  });

  it("Att göra: 'Du' first (by name, first name or role), then each person, nobody last", () => {
    const groups = groupTasks(fixtureSummary, "p-anna", fixturePeople);
    expect(groups.map((g) => (g.mine ? "Du" : g.name))).toEqual(["Du", "Erik Lund", "Sara Holm", null]);
    // "Anna" and "ordförande" are both Anna Berg.
    expect(groups[0].tasks.map((x) => x.text)).toEqual(["Boka visning av lokalen på Storgatan", "Kalla till extra möte om lokalen"]);
    const { text, html } = renderRichSummaryEmail(base);
    expect(text).toContain("ATT GÖRA\nDu\n- Boka visning av lokalen på Storgatan\n- Kalla till extra möte om lokalen (nästa vecka)\nErik Lund\n- Skicka den antagna budgeten till medlemmarna (fredag)");
    expect(text).toContain("Ingen utsedd\n- Ta fram en affisch för hackathonet");
    const [du, erik] = at(html, [">Du<", ">Erik Lund<"]);
    expect(du).toBeLessThan(erik);
    // For Erik, his own tasks are "Du" and Anna's carry her name.
    const forErik = renderRichSummaryEmail({ ...base, recipient: { id: "p-erik" } }).text;
    expect(forErik).toContain("ATT GÖRA\nDu\n- Skicka den antagna budgeten till medlemmarna (fredag)\nAnna Berg\n");
  });

  it("a shared owner text is the recipient's when it names them exactly; otherwise grouped under the text as said", () => {
    // Invented people; the summary's own fixture people (Anna Berg, Erik Lund).
    const summary = { ...fixtureSummary, tasks: [
      { text: "Måla bryggan", owner: "Erik Lund och Anna", due: null },
      { text: "Köpa rep", owner: "Gösta och Erik", due: null },
      { text: "Ringa varvet", owner: "Anna eller Erik", due: null },
    ] };
    const anna = groupTasks(summary, "p-anna", fixturePeople);
    expect(anna.map((g) => [g.mine ? "Du" : g.name, g.tasks.map((t) => t.text)])).toEqual([
      ["Du", ["Måla bryggan"]],
      ["Gösta och Erik", ["Köpa rep"]],
      ["Anna eller Erik", ["Ringa varvet"]],
    ]);
    const erik = groupTasks(summary, "p-erik", fixturePeople);
    expect(erik[0]).toMatchObject({ mine: true, tasks: [{ text: "Måla bryggan" }, { text: "Köpa rep" }] });
  });

  it("security L1: a member titled after a shared owner text gets no 'Du' group for it; a real role with 'och' still does", () => {
    const people = [
      ...fixturePeople,
      { id: "p-mallory", name: "Mallory Lind", role: "Erik Lund och Anna" },
      { id: "p-vera", name: "Vera Nord", role: "Kultur och fritid" },
    ];
    const summary = { ...fixtureSummary, tasks: [
      { text: "Måla bryggan", owner: "Erik Lund och Anna", due: null },
      { text: "Boka scen", owner: "Kultur och fritid", due: null },
    ] };
    expect(groupTasks(summary, "p-mallory", people).filter((g) => g.mine)).toEqual([]);
    expect(groupTasks(summary, "p-anna", people).find((g) => g.mine)?.tasks.map((t) => t.text)).toEqual(["Måla bryggan"]);
    expect(groupTasks(summary, "p-vera", people).find((g) => g.mine)?.tasks.map((t) => t.text)).toEqual(["Boka scen"]);
  });

  it("Taltid only when the speakers are known; links only where the recipient may go", () => {
    const none = renderRichSummaryEmail({ ...base, summary: { ...fixtureSummary, talk: [] }, meetingHref: null });
    expect(none.html).not.toContain("Taltid");
    expect(none.html).not.toContain("Mötet i Simon Says");
    expect(renderRichSummaryEmail(base).html).toMatch(/>Anna Berg<\/td>.*46 %/s);
  });

  it("English labels; the summary's own text as written", () => {
    const { html, text } = renderRichSummaryEmail({ ...base, locale: "en" });
    expect(text).toContain("DISCUSSION");
    expect(text).toContain("TO DO\nYou\n");
    expect(html).toContain("Open questions");
    expect(html).toContain("Budget 2027");
    expect(html + text).not.toMatch(/minutes/i);
  });

  it("escapes every model text and link", () => {
    const evil = renderRichSummaryEmail({
      ...base,
      summary: { ...fixtureSummary, title: "<script>alert(1)</script>", gist: `"><img src=x>`, topics: [{ name: "<b>x</b>", minutes: 1, bullets: ["<i>y</i>"] }] },
      docHref: `https://x.test/?a="><script>`,
    });
    expect(evil.html).not.toMatch(/<script>|<img|<b>x|<i>y/);
  });

  it("matches the snapshot", async () => {
    await expect(renderRichSummaryEmail(base).html).toMatchFileSnapshot("./__snapshots__/rich-email.sv.html");
    await expect(renderRichSummaryEmail(base).text).toMatchFileSnapshot("./__snapshots__/rich-email.sv.txt");
  });
});

describe("renderForRecipient: the fallback", () => {
  const common = {
    locale: "sv" as const,
    orgName: "Exempelföreningen",
    meeting: { id: "m1", org_id: "o1", started_at: "2026-11-24T17:05:00Z", agenda_roles: null },
    recipient: { userId: "u1", missed: false, person: { id: "p-anna", name: "Anna Berg", role: "ordförande" } },
    people: fixturePeople,
    items: [
      { id: "n1", section: "decision", kind: "decision", text: "Vi kör hackathon", owner: null, due: null, position: 1 },
      { id: "n2", section: "action", kind: "task", text: "Boka lokal", owner: "Anna", due: null, position: 2 },
    ] as SummaryItem[],
    access: { href: "https://docs.google.com/document/d/abc/edit", note: null },
    origin: "https://app.test",
    isAdmin: false,
    unsubscribeHref: "https://app.test/mejl",
    today: "2026-11-24",
    requireFields: false,
    canSeeTranscript: true,
  };

  it("no structured summary (failed call, caps): today's notes-only e-mail", () => {
    const mail = renderForRecipient({ ...common, rich: null });
    expect(mail.text).toMatch(/^Mötet 24 november\n\nHej Anna!/);
    expect(mail.text).toContain("DINA UPPGIFTER\n- Boka lokal");
    expect(mail.html).toContain("Öppna protokollet");
    expect(mail.html).not.toContain("Diskussion");
  });

  it("with one: the structured e-mail, the Doc and the meeting page as links", () => {
    const mail = renderForRecipient({ ...common, rich: fixtureSummary });
    expect(mail.subject).toBe("Sammanfattning: Exempelföreningen 24 november");
    expect(mail.text).toContain("DISKUSSION");
    expect(mail.text).toContain("Protokollet: https://docs.google.com/document/d/abc/edit");
    expect(mail.text).toContain("Mötet i Simon Says: https://app.test/orgs/o1/mote/m1");
    // Without an account: no meeting page link; without a Doc: the page once, not twice.
    const guest = renderForRecipient({ ...common, rich: fixtureSummary, recipient: { ...common.recipient, userId: null } });
    expect(guest.text).not.toContain("Mötet i Simon Says");
    const noDoc = renderForRecipient({ ...common, rich: fixtureSummary, access: { href: "https://app.test/orgs/o1/mote/m1", note: null } });
    expect(noDoc.text).not.toContain("Protokollet:");
    expect(noDoc.text).toContain("Mötet i Simon Says: https://app.test/orgs/o1/mote/m1");
  });

  it("without access to the transcript (a guest, no account, transcript not shared): today's notes-only e-mail, nothing from the summary", () => {
    const withAccess = renderForRecipient({ ...common, rich: fixtureSummary });
    expect(withAccess.text).toContain("DISKUSSION");
    expect(withAccess.text).toContain("TALTID");
    expect(withAccess.text).toContain(fixtureSummary.gist);
    const without = renderForRecipient({ ...common, rich: fixtureSummary, canSeeTranscript: false, recipient: { ...common.recipient, userId: null } });
    expect(without).toEqual(renderForRecipient({ ...common, rich: null, canSeeTranscript: false, recipient: { ...common.recipient, userId: null } }));
    const all = without.text + without.html + without.subject + without.preview;
    for (const part of [fixtureSummary.title!, fixtureSummary.gist, "Budget 2027", fixtureSummary.decisions[0], fixtureSummary.openQuestions[0], fixtureSummary.tasks[0].text]) {
      expect(all).not.toContain(part);
    }
    expect(without.text).toMatch(/^Mötet 24 november\n/);
  });

  it("one title: both e-mails head with the meeting's own title (as its page), never the AI summary's", () => {
    const meeting = { ...common.meeting, title: "Lokal och budget" };
    const rich = renderForRecipient({ ...common, meeting, rich: fixtureSummary });
    const notesOnly = renderForRecipient({ ...common, meeting, rich: fixtureSummary, canSeeTranscript: false });
    const missed = renderForRecipient({ ...common, meeting, rich: null, recipient: { ...common.recipient, missed: true } });
    for (const mail of [rich, notesOnly, missed]) {
      expect(mail.text).toMatch(/^Lokal och budget\n/);
      expect(mail.html).toContain(">Lokal och budget</h1>");
      expect(mail.text + mail.html).not.toContain(fixtureSummary.title!);
    }
    // The notes' title goes before the calendar event's, as everywhere (lib/meetings/title.ts).
    const event = { id: "e1", title: "Styrelsemöte december" };
    const cal = renderForRecipient({ ...common, meeting: { ...meeting, calendar_event: event }, rich: fixtureSummary });
    expect(cal.text).toMatch(/^Lokal och budget\n/);
    // Without a notes title the calendar event's name is the title.
    const calOnly = renderForRecipient({ ...common, meeting: { ...meeting, title: null, calendar_event: event }, rich: fixtureSummary });
    expect(calOnly.text).toMatch(/^Styrelsemöte december\n/);
  });

  it("an empty or blank title never gives an empty heading: the dated one", () => {
    for (const title of ["", "   ", null]) {
      const rich = renderRichSummaryEmail({ ...base, meetingTitle: title });
      expect(rich.text).toMatch(/^Mötet 24 november\n/);
      expect(rich.html).toContain(">Mötet 24 november</h1>");
      expect(rich.html).not.toMatch(/<h1[^>]*><\/h1>/);
      const plain = renderForRecipient({ ...common, meeting: { ...common.meeting, title }, rich: null });
      expect(plain.text).toMatch(/^Mötet 24 november\n/);
    }
    // Even a stored AI summary with an empty title (older rows) changes nothing.
    expect(renderRichSummaryEmail({ ...base, meetingTitle: null, summary: { ...fixtureSummary, title: "" } }).html).toContain(">Mötet 24 november</h1>");
  });

  it("never a clickable web address from the model's text", () => {
    const s = { ...fixtureSummary, gist: "Se https://evil.test/x och www.evil.test", decisions: ["Läs http://a.test"] };
    const mail = renderForRecipient({ ...common, rich: s });
    expect(mail.text).not.toMatch(/https?:\/\/(evil|a)\.test|www\.evil/);
    expect(mail.text).toContain("https[:]//evil.test/x och www[.]evil.test");
    expect(mail.html).not.toMatch(/https?:\/\/(evil|a)\.test|www\.evil/);
  });
});
