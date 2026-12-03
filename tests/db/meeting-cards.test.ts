import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// The Möten cards (lib/meetings/cards.ts) against the real schema: the AI summary (0085, server-only)
// reaches a card only for a viewer who passes transcript_visible (0069); everyone else gets the notes
// only. "Bara jag" imports (0082) stay the importer's own. Fictional data only.

vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));

const { createOrg, getOrg, joinOrg, listMeetings } = await import("@/lib/db/orgs");
const { loadMeetingCards } = await import("@/lib/meetings/cards");

// Sentinels: every transcript-derived field of the stored summary.
const S = {
  title: `SENTINEL-TITLE-${randomUUID()}`,
  gist: `SENTINEL-GIST-${randomUUID()}`,
  decision: `SENTINEL-DECISION-${randomUUID()}`,
  bullet: `SENTINEL-BULLET-${randomUUID()}`,
  topic: `SENTINEL-TOPIC-${randomUUID()}`,
  task: `SENTINEL-TASK-${randomUUID()}`,
  speaker: `SENTINEL-SPEAKER-${randomUUID()}`,
  question: `SENTINEL-QUESTION-${randomUUID()}`,
};

describe.skipIf(!hasLocalSupabase)("meeting cards: the AI summary only with transcript access", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;
  let meetingId: string;
  const db = () => adminClient();

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("cardsadmin"), createTestUser("cardsmember")]);
    const r = await createOrg(admin.db, "Kortföreningen");
    if (!r.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await db().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    const m = await db()
      .from("meetings")
      .insert({ org_id: orgId, started_by: admin.id, doc_id: `doc-${randomUUID()}`, notes_tab_id: "t", status: "done", ended_at: new Date().toISOString(), title: "Styrelsemöte i december" })
      .select("id")
      .single();
    if (m.error) throw new Error(m.error.message);
    meetingId = m.data.id as string;
    const items = await db().from("note_items").insert([
      { meeting_id: meetingId, id: "a1", section: "attendees", kind: "attendee", text: "Anna Berg, Erik Lund", position: 0 },
      { meeting_id: meetingId, id: "n1", section: "decision", kind: "decision", text: "Hackathon i mars", position: 1 },
      { meeting_id: meetingId, id: "n2", section: "action", kind: "task", text: "Boka lokal", owner: "Sara", position: 2 },
    ]);
    if (items.error) throw new Error(items.error.message);
    const summary = {
      v: 1,
      locale: "sv",
      title: S.title,
      gist: S.gist,
      topics: [{ name: S.topic, minutes: 3, bullets: [S.bullet] }],
      decisions: [S.decision],
      tasks: [{ owner: null, text: S.task, due: null }],
      openQuestions: [S.question],
      talk: [{ name: S.speaker, pct: 100 }],
      durationSeconds: 600,
      generatedAt: new Date().toISOString(),
    };
    expect((await db().from("meeting_ai_summaries").insert({ meeting_id: meetingId, summary })).error).toBeNull();
  });

  async function cardsFor(u: TestUser, isAdmin: boolean) {
    const userDb = u.db as SupabaseClient;
    const { data: org } = await userDb.from("orgs").select("*").eq("id", orgId).single();
    const meetings = await listMeetings(userDb, orgId);
    return loadMeetingCards(userDb, { orgId, userId: u.id, isAdmin, org: org!, meetings: meetings.map((m) => ({ id: m.id, title: "Styrelsemöte i december" })), and: "och" });
  }

  const sentinels = (out: unknown) => Object.values(S).filter((v) => JSON.stringify(out).includes(v));

  it("a member with transcript access gets the summary's lines (the positive control), under the meeting's own title", async () => {
    const out = await cardsFor(member, false);
    if (!out.ok) throw new Error("cards failed");
    const card = out.cards[meetingId];
    // One meeting, one title (lib/meetings/title.ts): never the stored AI title, for any viewer.
    expect(card.title).toBe("Styrelsemöte i december");
    expect(sentinels(out)).not.toContain(S.title);
    expect(card.takeaways).toEqual([
      { kind: "decision", text: S.decision },
      { kind: "gist", text: S.gist },
      { kind: "point", text: S.bullet },
    ]);
    // Närvarande wins over the speakers.
    expect(card.attendees).toEqual(["Anna Berg", "Erik Lund"]);
    // Only the card shape: never the stored summary's other fields.
    expect(sentinels(out)).not.toContain(S.question);
    expect(sentinels(out)).not.toContain(S.task);
  });

  it("the förening stops sharing its transcript: the member, and the admin, get the notes only and no sentinel at all", async () => {
    expect((await db().from("orgs").update({ share_transcript: false }).eq("id", orgId)).error).toBeNull();
    try {
      for (const [u, isAdmin] of [[member, false], [admin, true]] as const) {
        const out = await cardsFor(u, isAdmin);
        if (!out.ok) throw new Error("cards failed");
        expect(sentinels(out)).toEqual([]);
        expect(out.cards[meetingId]).toEqual({
          title: "Styrelsemöte i december",
          takeaways: [
            { kind: "decision", text: "Hackathon i mars" },
            { kind: "task", text: "Sara: Boka lokal" },
          ],
          attendees: ["Anna Berg", "Erik Lund"],
        });
      }
    } finally {
      await db().from("orgs").update({ share_transcript: true }).eq("id", orgId);
    }
  });

  it("someone outside the förening gets no cards for its meetings (RLS), and never the summary", async () => {
    const outsider = await createTestUser("cardsoutsider");
    const out = await loadMeetingCards(outsider.db as SupabaseClient, {
      orgId,
      userId: outsider.id,
      isAdmin: false,
      org: { kind: "forening" },
      meetings: [{ id: meetingId, title: null }],
      and: "och",
    });
    if (!out.ok) throw new Error("cards failed");
    expect(sentinels(out)).toEqual([]);
    expect(out.cards[meetingId]?.takeaways ?? []).toEqual([]);
  });

  it("a 'Bara jag' import is a card for its importer only", async () => {
    const pid = await db().rpc("save_history_protocol_as", {
      p_org_id: orgId,
      p_imported_by: admin.id,
      p_drive_file_id: `kort-${randomUUID().slice(0, 12)}`,
      p_section: 0,
      p_sections: 1,
      p_meeting_date: "2026-10-01",
      p_date_from: "doc",
      p_items: [
        { kind: "topic", text: "Budget", topic: null, owner: null, done: null },
        { kind: "decision", text: "Fast pris per månad", topic: null, owner: null, done: null },
      ],
      p_audience: "me",
    });
    expect(pid.error).toBeNull();
    const mine = await cardsFor(admin, true);
    const theirs = await cardsFor(member, false);
    if (!mine.ok || !theirs.ok) throw new Error("cards failed");
    expect(mine.imported.map((c) => ({ title: c.title, takeaways: c.takeaways }))).toEqual([{ title: "Budget", takeaways: [{ kind: "decision", text: "Fast pris per månad" }] }]);
    expect(theirs.imported).toEqual([]);
  });
  it("a Privat möte the member can't see is never on their cards, not even asked for by id; its starter (the admin) gets it", async () => {
    const PRIV = `SENTINEL-PRIVATE-${randomUUID()}`;
    const m = await db()
      .from("meetings")
      .insert({ org_id: orgId, started_by: admin.id, doc_id: `doc-${randomUUID()}`, notes_tab_id: "t", status: "done", ended_at: new Date().toISOString(), private: true })
      .select("id")
      .single();
    if (m.error) throw new Error(m.error.message);
    const privId = m.data.id as string;
    expect((await db().from("note_items").insert({ meeting_id: privId, id: "n1", section: "decision", kind: "decision", text: PRIV, position: 0 })).error).toBeNull();
    const summary = { v: 1, locale: "sv", title: PRIV, gist: PRIV, topics: [], decisions: [PRIV], tasks: [], openQuestions: [], talk: [], durationSeconds: 60, generatedAt: new Date().toISOString() };
    expect((await db().from("meeting_ai_summaries").insert({ meeting_id: privId, summary })).error).toBeNull();

    // The member's list never holds it, so the page never asks for it.
    expect((await listMeetings(member.db as SupabaseClient, orgId)).map((x) => x.id)).not.toContain(privId);
    expect(JSON.stringify(await cardsFor(member, false))).not.toContain(PRIV);
    // Even asked for by id (a bug upstream): nothing of it, notes or summary.
    const byId = await loadMeetingCards(member.db as SupabaseClient, { orgId, userId: member.id, isAdmin: false, org: { kind: "forening" }, meetings: [{ id: privId, title: null }], and: "och" });
    expect(JSON.stringify(byId)).not.toContain(PRIV);
    // Its starter, an admin, sees it (the positive control).
    expect(JSON.stringify(await cardsFor(admin, true))).toContain(PRIV);
  });

  it("a guest of a meeting (0067) gets no cards: the org page is not theirs, and never the summary", async () => {
    const guest = await createTestUser("cardsguest");
    expect((await db().from("meeting_guests").insert({ meeting_id: meetingId, user_id: guest.id, email: guest.email })).error).toBeNull();
    // Not a member: the org page (getOrg as the viewer) is a 404, so no cards render.
    expect(await getOrg(guest.db as SupabaseClient, orgId)).toBeNull();
    // Asked for the meeting by id anyway: no AI field, no import.
    const out = await loadMeetingCards(guest.db as SupabaseClient, { orgId, userId: guest.id, isAdmin: false, org: { kind: "forening" }, meetings: [{ id: meetingId, title: null }], and: "och" });
    if (!out.ok) throw new Error("cards failed");
    expect(sentinels(out)).toEqual([]);
    expect(out.cards[meetingId].title).toBeNull();
    expect(out.imported).toEqual([]);
  });
});
