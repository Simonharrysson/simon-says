import { describe, expect, it } from "vitest";
import { exportModel } from "@/lib/export/model";
import { buildOrgMeeting } from "@/lib/home/meeting";
import type { HomeMeeting } from "@/lib/home/tasks";
import { fixturePeople, fixtureSummary } from "@/lib/summaries/__fixtures__/rich-summary";
import { renderForRecipient } from "@/lib/summaries/send";
import { meetingCard } from "./takeaways";
import { meetingTitle } from "./title";

// One meeting, one title (lib/meetings/title.ts): the meeting's own (notes title → calendar event →
// agenda), the same on its card, its page, its download and in both e-mails, for a member, a
// transcript reader and a guest alike. The AI summary's title (stored on older rows) is never shown.
// Fictional data only.

const meeting = {
  id: "m1",
  org_id: "o1",
  started_at: "2026-12-09T11:00:00Z",
  status: "done",
  agenda_roles: null,
  title: "Rekrytering och intervjuplanering",
} satisfies HomeMeeting;
const OWN = "Rekrytering och intervjuplanering";
const AI = { ...fixtureSummary, title: "Rekryteringsmöte – intervjuer vecka 50, affischer och kickoff" };

const page = (role: string) => buildOrgMeeting({ userId: "u1", org: { id: "o1", name: "Exempelföreningen" }, meeting, role, rows: [], people: [], and: "och" });

const mail = (canSeeTranscript: boolean, userId: string | null) =>
  renderForRecipient({
    rich: AI,
    canSeeTranscript,
    locale: "sv",
    orgName: "Exempelföreningen",
    meeting,
    recipient: { userId, missed: false, person: { id: "p-anna", name: "Anna Berg", role: null } },
    people: fixturePeople,
    items: [],
    access: { href: "https://docs.google.com/document/d/abc/edit", note: null },
    origin: "https://app.test",
    isAdmin: false,
    unsubscribeHref: "https://app.test/mejl",
    today: "2026-12-09",
    requireFields: false,
  });

describe("one meeting, one title, for every viewer", () => {
  it("the title is the meeting's own (meetingTitle)", () => {
    expect(meetingTitle(meeting, "och")).toBe(OWN);
  });

  it("a recurring calendar name does not hide the notes title, for any viewer", () => {
    const recurring = { ...meeting, calendar_event: { title: "Lunchmöte" } };
    expect(meetingTitle(recurring, "och")).toBe(OWN);
    for (const role of ["admin", "member", "guest"]) {
      const p = buildOrgMeeting({ userId: "u1", org: { id: "o1", name: "Exempelföreningen" }, meeting: recurring, role, rows: [], people: [], and: "och" });
      expect(p.meeting.title).toBe(OWN);
      expect(exportModel({ ...p, aiSummary: AI }).title).toBe(OWN);
    }
  });

  it("the Möten card: the same for a transcript reader (with the AI summary) and a member without", () => {
    const base = { notesTitle: meetingTitle(meeting, "och"), decisions: [], tasks: [], attendees: [] };
    expect(meetingCard({ ...base, ai: { gist: AI.gist, decisions: AI.decisions, topics: AI.topics, talk: AI.talk, tasks: AI.tasks } }).title).toBe(OWN);
    expect(meetingCard(base).title).toBe(OWN);
  });

  it("the meeting page and its download: the same for an admin, a member and a guest", () => {
    for (const role of ["admin", "member", "guest"]) {
      expect(page(role).meeting.title).toBe(OWN);
      expect(exportModel({ ...page(role), aiSummary: AI }).title).toBe(OWN);
    }
  });

  it("both e-mails: the structured one (transcript reader) and the notes-only one (member, guest)", () => {
    for (const m of [mail(true, "u1"), mail(false, "u1"), mail(false, null)]) {
      expect(m.text.split("\n")[0]).toBe(OWN);
      expect(m.text + m.html).not.toContain(AI.title);
    }
  });
});
