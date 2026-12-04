import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// Sök (0101) against the real schema, as each user's own client (auth.uid()) and through the MCP
// wrapper: another org's meetings never come back; a Företag's group and private meetings stay
// with those who may see them; transcript lines only where the org shares its transcript (never
// a Privat space); another user's Privat never; imports by their audience; never a deleted line,
// an info cell, a Må-runda row or a line in a Må-runda window. Fictional data.

vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));

const { searchAsUser, searchForUser } = await import("@/lib/search/read");
const { snippetText } = await import("@/lib/search/query");

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

describe.skipIf(!hasLocalSupabase)("search_meetings (0101)", () => {
  let admin: ReturnType<typeof adminClient>;
  let anna: TestUser, jonas: TestUser, maja: TestUser, outsider: TestUser, fmember: TestUser;
  let bolag: string, forening: string, grannar: string;
  let devMeeting: string, privateMeeting: string, allMeeting: string, fMeeting: string, otherMeeting: string;
  let annaPrivat: string, annaRecording: string;
  const ids = async (u: TestUser, q: string, all = true) => (await searchAsUser(u.db, q, { all })).map((r) => r.id);

  const meeting = async (org: string, by: string, title: string | null, over: Record<string, unknown> = {}) =>
    (must("meeting", await admin.from("meetings").insert({ org_id: org, started_by: by, doc_id: "doc", notes_tab_id: "t.0", status: "done", ended_at: new Date().toISOString(), title, ...over }).select("id").single()) as { id: string }).id;

  async function transcript(meetingId: string, lines: { text: string; ms: number }[]) {
    const session = `el-${randomUUID()}`;
    must("session", await admin.from("el_sessions").insert({ id: session, meeting_id: meetingId, max_seconds: 3600 }));
    must("speaker", await admin.from("speaker_map").insert({ meeting_id: meetingId, el_session_id: session, speaker_label: "speaker_0", display_name: "Karin Sjö" }));
    must(
      "segments",
      await admin.from("segments").insert(
        lines.map((l, i) => ({ meeting_id: meetingId, el_session_id: session, segment_index: i, run_index: 0, speaker: "speaker_0", text: l.text, start_ms: l.ms, end_ms: l.ms + 4000, tick_no: 1 })),
      ),
    );
  }

  beforeAll(async () => {
    admin = adminClient();
    [anna, jonas, maja, outsider, fmember] = await Promise.all(["s-anna", "s-jonas", "s-maja", "s-out", "s-fmem"].map((l) => createTestUser(l)));

    // A Företag with a tree: Jonas in Utveckling, Maja in Kommunikation, Anna admin.
    bolag = must("create", await admin.rpc("create_foretag", { p_user: anna.id, p_name: "Sökbolaget", p_root_name: "VD", p_person_name: "Anna" })) as string;
    const root = (must("root", await admin.from("groups").select("id").eq("org_id", bolag).single()) as { id: string }).id;
    const group = async (name: string) => (must(name, await admin.from("groups").insert({ org_id: bolag, name, parent_group_id: root }).select("id").single()) as { id: string }).id;
    const [dev, com] = [await group("Utveckling"), await group("Kommunikation")];
    must("members", await admin.from("org_members").insert([jonas, maja].map((u) => ({ org_id: bolag, user_id: u.id, role: "member" }))));
    must(
      "people",
      await admin.from("people").insert([
        { org_id: bolag, name: "Jonas", member_user_id: jonas.id, group_id: dev },
        { org_id: bolag, name: "Maja", member_user_id: maja.id, group_id: com },
      ]),
    );
    devMeeting = await meeting(bolag, jonas.id, "Sprintmöte", { group_id: dev });
    privateMeeting = await meeting(bolag, jonas.id, "Lönesamtal", { private: true });
    allMeeting = await meeting(bolag, anna.id, "Hela bolaget", { agenda_roles: { "ag-1": "checkin" } });
    must(
      "notes",
      // One bulk insert sends every key on every row (null where missing): give each row all of them.
      await admin.from("note_items").insert([
        { meeting_id: devMeeting, id: "d1", section: "decision", text: "Vi lanserar rymdraketen i mars", said_at_ms: 61_000 },
        { meeting_id: privateMeeting, id: "d1", section: "decision", text: "Rymdraketen får mer budget" },
        { meeting_id: allMeeting, id: "d1", section: "decision", text: "Julfesten blir den 18 december" },
        { meeting_id: allMeeting, id: "n1", section: "decision", text: "Raderad julfest", deleted_by_human: true },
        { meeting_id: allMeeting, id: "n2", section: "decision", text: "Mående julfest", anchor: "ag-1" },
        { meeting_id: allMeeting, id: "n3", section: "decision", text: "Infocell julfest", anchor: "info.x" },
      ].map((r) => ({ deleted_by_human: false, anchor: null, said_at_ms: null, ...r }))),
    );

    // A förening that shares its transcript, with a Må-runda window at 02:00–03:00.
    forening = (must("forening", await admin.from("orgs").insert({ name: "Sökföreningen", created_by: anna.id, share_transcript: true }).select("id").single()) as { id: string }).id;
    must("fmembers", await admin.from("org_members").upsert([{ org_id: forening, user_id: anna.id, role: "admin" }, { org_id: forening, user_id: fmember.id, role: "member" }], { onConflict: "org_id,user_id", ignoreDuplicates: true }));
    fMeeting = await meeting(forening, anna.id, "Styrelsemöte", { checkin_window: { startMs: 120_000, endMs: 180_000, closed: true } });
    await transcript(fMeeting, [
      { text: "Vi pratar om kanotuthyrningen nu", ms: 60_000 },
      { text: "Jag mår dåligt, kanotuthyrningen stressar mig", ms: 150_000 },
    ]);

    // Another org (the outsider's) with the same words.
    grannar = (must("grannar", await admin.from("orgs").insert({ name: "Grannföreningen", created_by: outsider.id }).select("id").single()) as { id: string }).id;
    must("gmember", await admin.from("org_members").upsert({ org_id: grannar, user_id: outsider.id, role: "admin" }, { onConflict: "org_id,user_id", ignoreDuplicates: true }));
    otherMeeting = await meeting(grannar, outsider.id, "Rymdraketen hos grannarna");
    must("gnote", await admin.from("note_items").insert({ meeting_id: otherMeeting, id: "d1", section: "decision", text: "Julfesten och kanotuthyrningen" }));

    // Anna's Privat recording, with a transcript: searchable by Anna only, never in its Må-runda window.
    annaPrivat = must("privat", await anna.db.rpc("ensure_my_privat_space")) as string;
    const ctx = (must("ctx", await admin.from("contexts").insert({ org_id: annaPrivat, name: "Kurs TDDE99" }).select("id").single()) as { id: string }).id;
    annaRecording = await meeting(annaPrivat, anna.id, null, { context_id: ctx, doc_id: null, notes_tab_id: null, checkin_window: { startMs: 100_000, endMs: 200_000, closed: true } });
    must("summary", await admin.from("private_summaries").insert({ meeting_id: annaRecording, context_id: ctx, summary: "Tentamen om bayesiska nätverk", decisions: ["Plugga kapitel fyra"], facts: [] }));
    await transcript(annaRecording, [
      { text: "Hemlig privat kanotuthyrningen", ms: 10_000 },
      { text: "Privat måendet i fönstret", ms: 150_000 },
    ]);

    // Imports: one for every member, one only for Anna ("Bara jag").
    const protocol = async (audience: string, text: string) => {
      const p = (must("protocol", await admin.from("history_protocols").insert({ org_id: forening, drive_file_id: `drive${randomUUID().replace(/-/g, "")}`, meeting_date: "2025-05-01", date_from: "doc", imported_by: anna.id, audience }).select("id").single()) as { id: string }).id;
      must("items", await admin.from("history_items").insert([
        { protocol_id: p, org_id: forening, position: 0, kind: "decision", text },
        { protocol_id: p, org_id: forening, position: 1, kind: "report", text: `Må-runda: ${text}`, topic: "Må-runda" },
      ]));
      return p;
    };
    await protocol("org", "Bryggan målas om i juni");
    await protocol("me", "Styrelsearvodet höjs");
  });

  it("another org's meetings never come back", async () => {
    expect(await ids(anna, "rymdraketen")).not.toContain(otherMeeting);
    expect(await ids(outsider, "rymdraketen")).toEqual([otherMeeting]);
    expect(await ids(maja, "julfesten")).not.toContain(otherMeeting);
  });

  it("a Företag's group and private meetings: only those who may see them", async () => {
    expect(await ids(maja, "rymdraketen")).toEqual([]);
    expect(await ids(jonas, "rymdraketen")).toEqual(expect.arrayContaining([devMeeting, privateMeeting]));
    expect((await ids(anna, "rymdraketen")).sort()).toEqual([devMeeting, privateMeeting].sort());
    // And through MCP, for the same users.
    expect((await searchForUser(admin, maja.id, "rymdraketen", { all: true })).map((r) => r.id)).toEqual([]);
    expect((await searchForUser(admin, jonas.id, "rymdraketen", { all: true })).map((r) => r.id)).toContain(devMeeting);
  });

  it("never a deleted line, an info cell or a Må-runda row", async () => {
    const [r] = await searchAsUser(maja.db, "julfest", { all: true });
    expect(r.id).toBe(allMeeting);
    expect(r.hits.map((h) => snippetText(h.text))).toEqual(["Julfesten blir den 18 december"]);
  });

  it("word forms, prefixes, every word or any word; a snippet marks the match; a moment links", async () => {
    const [r] = await searchAsUser(jonas.db, "lansera rymdraket", { all: true });
    expect(r).toMatchObject({ id: devMeeting, orgName: "Sökbolaget", orgKind: "foretag", title: "Sprintmöte" });
    expect(r.hits[0]).toMatchObject({ source: "decision", itemId: "d1", atMs: 61_000 });
    expect(r.hits[0].text).toContain("");
    expect(await ids(jonas, "rymdraketen kanelbulle", true)).toEqual([]);
    expect(await ids(jonas, "rymdraketen kanelbulle", false)).toContain(devMeeting);
    // Every word somewhere in the meeting, not on one line: the title and a decision.
    expect(await ids(jonas, "sprintmöte rymdraketen")).toEqual([devMeeting]);
    // Stopwords are left out: next to other words, and alone (nothing, at once).
    expect(await ids(maja, "den julfesten")).toEqual([allMeeting]);
    expect(await ids(maja, "den")).toEqual([]);
    expect(await ids(maja, "och den")).toEqual([]);
  });

  it("transcript lines only where the org shares its transcript, never in the Må-runda window", async () => {
    const [r] = await searchAsUser(fmember.db, "kanotuthyrningen", { all: true });
    expect(r.id).toBe(fMeeting);
    expect(r.hits.map((h) => [h.source, snippetText(h.text), h.who])).toEqual([["transcript", "Vi pratar om kanotuthyrningen nu", "Karin Sjö"]]);
    expect(await ids(fmember, "styrelsemöte kanotuthyrningen")).toEqual([fMeeting]);
    must("off", await admin.from("orgs").update({ share_transcript: false }).eq("id", forening));
    expect(await ids(fmember, "kanotuthyrningen")).toEqual([]);
    // A hidden line never completes a Sök either (the title alone matches one word).
    expect(await ids(fmember, "styrelsemöte kanotuthyrningen")).toEqual([]);
    expect(await ids(fmember, "styrelsemöte")).toEqual([fMeeting]);
    must("on", await admin.from("orgs").update({ share_transcript: true }).eq("id", forening));
  });

  it("Privat: the owner finds the summary and their own transcript; nobody else finds anything", async () => {
    const [r] = await searchAsUser(anna.db, "bayesiska", { all: true });
    expect(r).toMatchObject({ id: annaRecording, orgKind: "privat", contextName: "Kurs TDDE99" });
    expect(r.hits[0].source).toBe("summary");
    const [own] = await searchAsUser(anna.db, "hemlig privat", { all: true });
    expect(own.id).toBe(annaRecording);
    expect(own.hits.map((h) => [h.source, snippetText(h.text)])).toEqual([["transcript", "Hemlig privat kanotuthyrningen"]]);
    // Never a line in the recording's Må-runda window.
    expect(await ids(anna, "måendet fönstret")).toEqual([]);
    for (const u of [jonas, fmember, outsider]) {
      expect(await ids(u, "bayesiska")).toEqual([]);
      expect(await ids(u, "hemlig privat")).toEqual([]);
      expect((await searchForUser(admin, u.id, "hemlig privat", { all: true })).map((x) => x.id)).toEqual([]);
    }
    // Through MCP, for Anna: her own.
    expect((await searchForUser(admin, anna.id, "hemlig privat", { all: true })).map((x) => x.id)).toEqual([annaRecording]);
  });

  it("a transcript hit opens the sheet at that line: the shared org's members only, never Privat or the Må-runda window", async () => {
    const { readLinesAt } = await import("@/lib/meetings/moments");
    const lines = await readLinesAt(admin, fmember.id, fMeeting, 60_000, 4);
    expect(lines.filter((l) => l.source).map((l) => [l.text, l.speaker])).toEqual([["Vi pratar om kanotuthyrningen nu", "Karin Sjö"]]);
    // The line in the window is never context either.
    expect(lines.map((l) => l.text)).not.toContain("Jag mår dåligt, kanotuthyrningen stressar mig");
    expect(await readLinesAt(admin, fmember.id, fMeeting, 150_000, 4)).toEqual([]);
    expect(await readLinesAt(admin, outsider.id, fMeeting, 60_000, 4)).toEqual([]);
    expect(await readLinesAt(admin, jonas.id, annaRecording, 10_000, 4)).toEqual([]);
    expect(await readLinesAt(admin, fmember.id, fMeeting, 61_000, 4)).toEqual([]);
    // A meeting still running (or a Testmöte): nothing.
    must("live", await admin.from("meetings").update({ status: "live" }).eq("id", fMeeting));
    expect(await readLinesAt(admin, fmember.id, fMeeting, 60_000, 4)).toEqual([]);
    must("done", await admin.from("meetings").update({ status: "done" }).eq("id", fMeeting));
    expect((await fmember.db.rpc("transcript_lines_at", { p_user: fmember.id, p_meeting_id: fMeeting, p_ms: 60_000, p_context: 2 })).error).not.toBeNull();
  });

  it("imports by their audience, never a Må-runda line", async () => {
    const memberHits = await searchAsUser(fmember.db, "bryggan", { all: true });
    expect(memberHits.map((r) => [r.kind, r.hits.map((h) => snippetText(h.text))])).toEqual([["import", ["Bryggan målas om i juni"]]]);
    expect(await ids(fmember, "styrelsearvodet")).toEqual([]);
    expect((await searchAsUser(anna.db, "styrelsearvodet", { all: true })).map((r) => r.kind)).toEqual(["import"]);
    expect(await ids(outsider, "bryggan")).toEqual([]);
  });

  it("signed out, raw tsquery and the helpers: nothing", async () => {
    const { createClient } = await import("@supabase/supabase-js");
    const signedOut = createClient(process.env.LOCAL_SUPABASE_API_URL!, process.env.LOCAL_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    expect((await signedOut.rpc("search_meetings", { p_terms: ["julfesten"], p_all: true, p_limit: 20 })).error).not.toBeNull();
    // More than 50 words: refused.
    const many = Array.from({ length: 51 }, (_, i) => `ord${i}`);
    expect((await maja.db.rpc("search_meetings", { p_terms: many, p_all: true, p_limit: 20 })).error).not.toBeNull();
    expect((await maja.db.rpc("search_meetings", { p_terms: many.slice(0, 50), p_all: true, p_limit: 20 })).error).toBeNull();
    // Syntax is never syntax.
    expect((await maja.db.rpc("search_meetings", { p_terms: ["julf:* | rymd:*", "!&()<->"], p_all: true, p_limit: 20 })).error).toBeNull();
    for (const fn of ["search_term_queries", "search_in_checkin", "search_checkin_label", "mcp_search_meetings"]) {
      const args =
        fn === "search_term_queries"
          ? { p_terms: ["x"] }
          : fn === "search_in_checkin"
            ? { p_window: {}, p_ms: 0 }
            : fn === "search_checkin_label"
              ? { p_topic: "x" }
              : { p_user: anna.id, p_terms: ["rymdraketen"], p_all: true, p_limit: 5 };
      expect((await maja.db.rpc(fn, args)).error, fn).not.toBeNull();
    }
  });

  it("a common word over many lines stays fast and bounded", async () => {
    const bulk = await meeting(forening, anna.id, "Bulkmöte");
    const session = `el-${randomUUID()}`;
    must("session", await admin.from("el_sessions").insert({ id: session, meeting_id: bulk, max_seconds: 36000 }));
    for (let b = 0; b < 3; b++) {
      must(
        "bulk segments",
        await admin.from("segments").insert(
          Array.from({ length: 1000 }, (_, j) => {
            const i = b * 1000 + j;
            return { meeting_id: bulk, el_session_id: session, segment_index: i, run_index: 0, speaker: "speaker_0", text: `Styrelsen pratar om punkt ${i} igen`, start_ms: 1000 * i, end_ms: 1000 * i + 900, tick_no: 1 };
          }),
        ),
      );
    }
    must(
      "bulk notes",
      await admin.from("note_items").insert(
        Array.from({ length: 1500 }, (_, i) => ({ meeting_id: bulk, id: `b${i}`, section: "decision", text: `Styrelsen beslutar punkt ${i}`, deleted_by_human: false, position: i })),
      ),
    );
    for (const all of [true, false]) {
      const t0 = Date.now();
      const r = await searchAsUser(fmember.db, "styrelsen punkt", { all });
      expect(Date.now() - t0).toBeLessThan(3000);
      const hit = r.find((x) => x.id === bulk)!;
      expect(hit.hits.length).toBeLessThanOrEqual(3);
    }
  });
});
