import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";
import type { NoteItemRow } from "@/lib/db/types";

// The meeting's document in the app (PR A): GET /api/meetings/<id>/document and the line edits
// (PATCH /api/meetings/<id>/lines), against the local stack as real signed-in users, and the
// human-edit lock in the tick's save (0091 save_note_rows). A meeting without a Google Doc, so
// nothing reaches Google. Fictional data only.
const m = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));

const { PATCH } = await import("@/app/api/meetings/[id]/lines/route");
const { GET } = await import("@/app/api/meetings/[id]/document/route");
const { editLine, defaultEditDeps } = await import("@/lib/document/edit");
const { ensurePrivatSpace } = await import("@/lib/privat/space");

const patch = (meetingId: string, body: unknown) =>
  PATCH(
    new NextRequest(`https://x.test/api/meetings/${meetingId}/lines`, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
    { params: Promise.resolve({ id: meetingId }) },
  );
const read = (meetingId: string) => GET(new NextRequest(`https://x.test/api/meetings/${meetingId}/document`), { params: Promise.resolve({ id: meetingId }) });

const db = () => adminClient();
const row = async (meetingId: string, id: string) =>
  (await db().from("note_items").select("*").eq("meeting_id", meetingId).eq("id", id).maybeSingle()).data as NoteItemRow | null;

async function seedDoclessMeeting(orgId: string, startedBy: string): Promise<string> {
  const { data, error } = await db().from("meetings").insert({ org_id: orgId, started_by: startedBy, doc_id: null, notes_tab_id: null, status: "live" }).select("id").single();
  if (error) throw new Error(`seed meeting: ${error.message}`);
  const id = data.id as string;
  const { error: e2 } = await db()
    .from("note_items")
    .insert([
      { meeting_id: id, id: "n1", section: "note", text: "Kassan är 12 400 kr", position: 0 },
      { meeting_id: id, id: "n2", section: "decision", text: "Höstfesten blir 14 november", position: 0 },
      { meeting_id: id, id: "n3", section: "action", text: "Boka lokalen", position: 0 },
    ]);
  if (e2) throw new Error(`seed rows: ${e2.message}`);
  return id;
}

describe.skipIf(!hasLocalSupabase)("meeting document: read and line edits", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let otherAdmin: TestUser;
  let guest: TestUser;
  let orgId: string;
  let meetingId: string;
  let personId: string;

  beforeAll(async () => {
    [admin, member, outsider, otherAdmin, guest] = await Promise.all([
      createTestUser("ln-admin"),
      createTestUser("ln-member"),
      createTestUser("ln-out"),
      createTestUser("ln-other"),
      createTestUser("ln-guest"),
    ]);
    const r = await createOrg(admin.db, "Schackklubben Löparen");
    const o = await createOrg(otherAdmin.db, "Bokcirkeln Sidan");
    if (!r.ok || !o.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await db().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    const { data: p, error } = await db().from("people").insert({ org_id: orgId, name: "Fia Fiktiv" }).select("id").single();
    if (error) throw new Error(error.message);
    personId = p.id as string;
    meetingId = await seedDoclessMeeting(orgId, admin.id);
    expect((await db().from("meeting_guests").insert({ meeting_id: meetingId, user_id: guest.id, email: guest.email })).error).toBeNull();
  });

  it("a member reads the document, editable, with the org's people", async () => {
    m.db = member.db;
    const res = await read(meetingId);
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.canEdit).toBe(true);
    expect(view.people).toEqual([{ id: personId, name: "Fia Fiktiv" }]);
    const lines = [...view.doc.groups, view.doc.tasks].filter(Boolean).flatMap((g: { lines: { id: string; kind: string }[] }) => g.lines);
    expect(lines.map((l: { id: string; kind: string }) => [l.id, l.kind])).toEqual(
      expect.arrayContaining([
        ["n1", "fact"],
        ["n2", "decision"],
        ["n3", "task"],
      ]),
    );
  });

  it("a guest reads it read-only, without the org's people; an outsider or another org gets 404", async () => {
    m.db = guest.db;
    const res = await read(meetingId);
    expect(res.status).toBe(200);
    const view = await res.json();
    expect(view.canEdit).toBe(false);
    expect(view.people).toEqual([]);
    for (const u of [outsider, otherAdmin]) {
      m.db = u.db;
      expect((await read(meetingId)).status).toBe(404);
    }
  });

  it("a member edits a line: new words, owner, due, tick; each a person's (locked, edited_at, edited_by)", async () => {
    m.db = member.db;
    expect((await patch(meetingId, { op: "text", id: "n2", text: "Höstfesten blir 21 november" })).status).toBe(200);
    expect((await patch(meetingId, { op: "owner", id: "n3", personId })).status).toBe(200);
    expect((await patch(meetingId, { op: "due", id: "n3", date: "2026-12-05" })).status).toBe(200);
    expect((await patch(meetingId, { op: "done", id: "n3", done: true })).status).toBe(200);
    const n2 = (await row(meetingId, "n2"))!;
    expect(n2).toMatchObject({ text: "Höstfesten blir 21 november", locked: true, edited_by: member.id });
    expect(n2.edited_at).toBeTruthy();
    expect(await row(meetingId, "n3")).toMatchObject({ owner: "Fia Fiktiv", owner_person_id: personId, due_date: "2026-12-05", done: true, locked: true });
  });

  it("a task and its copy in the tasks section change together: tick or edit either, both follow", async () => {
    expect(
      (
        await db()
          .from("note_items")
          .insert([
            { meeting_id: meetingId, id: "n4", section: "action", text: "Skicka kallelsen", position: 5 },
            { meeting_id: meetingId, id: "n4-t", section: "action", text: "Skicka kallelsen", position: 6, anchor: "tasks", copy_of: "n4" },
          ])
      ).error,
    ).toBeNull();
    m.db = member.db;
    expect((await patch(meetingId, { op: "done", id: "n4-t", done: true })).status).toBe(200);
    expect((await patch(meetingId, { op: "text", id: "n4", text: "Skicka kallelsen i dag" })).status).toBe(200);
    for (const id of ["n4", "n4-t"]) expect(await row(meetingId, id)).toMatchObject({ done: true, text: "Skicka kallelsen i dag", locked: true });
  });

  it("a member adds and deletes a line; a deleted line stays as deleted by a person", async () => {
    m.db = member.db;
    const res = await patch(meetingId, { op: "add", anchor: "notes", kind: "decision", text: "Vi köper en ny klocka" });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(await row(meetingId, id)).toMatchObject({ section: "decision", text: "Vi köper en ny klocka", locked: true, edited_by: member.id });
    expect((await patch(meetingId, { op: "delete", id: "n1" })).status).toBe(200);
    expect(await row(meetingId, "n1")).toMatchObject({ deleted_by_human: true, locked: true });
  });

  it("a guest, an outsider or another org's admin can't edit (404, nothing changed); signed out 401; bad input 400", async () => {
    const before = await row(meetingId, "n3");
    for (const u of [guest, outsider, otherAdmin]) {
      m.db = u.db;
      expect((await patch(meetingId, { op: "text", id: "n3", text: "Kapat" })).status).toBe(404);
      expect((await patch(meetingId, { op: "add", anchor: "notes", kind: "fact", text: "Kapat" })).status).toBe(404);
    }
    expect(await row(meetingId, "n3")).toEqual(before);
    m.db = member.db;
    expect((await patch(meetingId, { op: "text", id: "n3", text: "" })).status).toBe(400);
    expect((await patch(meetingId, { op: "owner", id: "n3", personId: randomUUID() })).status).toBe(400);
    expect((await patch(meetingId, { op: "text", id: "nope", text: "x" })).status).toBe(404);
    m.db = { auth: { getUser: async () => ({ data: { user: null } }) } } as unknown as SupabaseClient;
    expect((await patch(meetingId, { op: "text", id: "n3", text: "x" })).status).toBe(401);
  });

  it("the tick's save never overwrites or drops a line a person edited after the tick read it", async () => {
    const id = await seedDoclessMeeting(orgId, admin.id);
    const lease = randomUUID();
    expect((await db().from("meetings").update({ tick_lease_id: lease }).eq("id", id)).error).toBeNull();
    // The tick reads the rows (nobody has edited yet)...
    const { data: read0 } = await db().from("note_items").select("*").eq("meeting_id", id);
    const stale = (read0 ?? []) as NoteItemRow[];
    // ...a person edits n2 meanwhile...
    m.db = member.db;
    expect((await patch(id, { op: "text", id: "n2", text: "Höstfesten blir 28 november" })).status).toBe(200);
    // ...and the tick saves without n3 (and, first, without n2 too), then with its own rewrite of n2.
    const rows = stale
      .filter((r) => r.id !== "n3")
      .map(({ meeting_id: _m, ...r }) => (r.id === "n2" ? { ...r, text: "Motorn skrev om det här", locked: false } : r));
    const { data: saved, error } = await db().rpc("save_note_rows", { p_meeting_id: id, p_lease_id: lease, p_rows: rows.filter((r) => r.id !== "n2") });
    expect(error).toBeNull();
    expect(saved).toBe(true);
    // n2 left out of the save: an edited row is never deleted.
    expect(await row(id, "n2")).toMatchObject({ text: "Höstfesten blir 28 november", locked: true });
    // An unedited row the tick dropped is gone, as before 0091.
    expect(await row(id, "n3")).toBeNull();
    // n2 written with what the tick read (edited_at null): the person's edit stands.
    const { error: e2 } = await db().rpc("save_note_rows", { p_meeting_id: id, p_lease_id: lease, p_rows: rows });
    expect(e2).toBeNull();
    expect(await row(id, "n2")).toMatchObject({ text: "Höstfesten blir 28 november", locked: true, edited_by: member.id });
  });

  it("any member ticks or unticks any task, during and after the meeting (decided 2026-12-03); who ticked is kept and shown", async () => {
    const id = await seedDoclessMeeting(orgId, admin.id);
    const { data: mine, error } = await db().from("people").insert({ org_id: orgId, name: "Mia Medlem", member_user_id: member.id }).select("id").single();
    if (error) throw new Error(error.message);
    expect(
      (
        await db()
          .from("note_items")
          .insert([
            { meeting_id: id, id: "n5", section: "action", text: "Skicka inbjudan", owner: "Fia Fiktiv", owner_person_id: personId, position: 1 },
            { meeting_id: id, id: "n6", section: "action", text: "Köp fika", owner: "Mia Medlem", owner_person_id: mine.id, position: 2 },
          ])
      ).error,
    ).toBeNull();
    // Live: any member ticks any task.
    m.db = member.db;
    expect((await patch(id, { op: "done", id: "n5", done: true })).status).toBe(200);
    expect((await patch(id, { op: "done", id: "n5", done: false })).status).toBe(200);
    expect((await db().from("meetings").update({ status: "done", ended_at: new Date().toISOString() }).eq("id", id)).error).toBeNull();
    // Done: the member ticks Fia's task too; who ticked is kept, and named on the page.
    expect((await patch(id, { op: "done", id: "n5", done: true })).status).toBe(200);
    expect(await row(id, "n5")).toMatchObject({ done: true, done_by: member.id });
    const asMember = await (await read(id)).json();
    expect(asMember.untickable).toEqual([]);
    const n5 = [...asMember.doc.groups, asMember.doc.tasks].filter(Boolean).flatMap((g: { lines: { id: string }[] }) => g.lines).find((l: { id: string }) => l.id === "n5");
    expect(n5).toMatchObject({ done: true, doneBy: "Mia Medlem" });
    // Untick stays available; it clears who ticked.
    expect((await patch(id, { op: "done", id: "n5", done: false })).status).toBe(200);
    expect(await row(id, "n5")).toMatchObject({ done: false, done_by: null });
    m.db = admin.db;
    expect((await patch(id, { op: "done", id: "n6", done: true })).status).toBe(200);
    expect(await row(id, "n6")).toMatchObject({ done: true, done_by: admin.id });
  });

  it("an add sent twice with the page's id is one line", async () => {
    m.db = member.db;
    const body = { op: "add", anchor: "notes", kind: "fact", text: "Nycklarna hos vaktmästaren", id: "p00112233aabb" };
    expect((await patch(meetingId, body)).status).toBe(200);
    expect((await patch(meetingId, body)).status).toBe(200);
    const { count } = await db().from("note_items").select("id", { count: "exact", head: true }).eq("meeting_id", meetingId).eq("text", body.text);
    expect(count).toBe(1);
  });

  it("a Doc write that fails leaves the rows as they were (rows first, then put back): never DB and Doc apart", async () => {
    const { data, error } = await db().from("meetings").insert({ org_id: orgId, started_by: admin.id, doc_id: "doc", notes_tab_id: "t.notes", status: "live" }).select("id").single();
    if (error) throw new Error(error.message);
    const id = data.id as string;
    expect((await db().from("note_items").insert({ meeting_id: id, id: "n2", section: "decision", text: "Vi kör", position: 0 })).error).toBeNull();
    const before = await row(id, "n2");
    const deps = { ...defaultEditDeps, getAuth: async () => ({}) as never, readTab: async () => Promise.reject(new Error("Docs down")) };
    expect(await editLine(member.db, member.id, id, { op: "text", id: "n2", text: "Vi kör inte" }, deps)).toEqual({ ok: false, error: "doc_failed" });
    expect(await row(id, "n2")).toEqual(before);
    expect(await editLine(member.db, member.id, id, { op: "add", anchor: "notes", kind: "fact", text: "Ny", id: "p00112233ccdd" }, deps)).toEqual({ ok: false, error: "doc_failed" });
    expect(await row(id, "p00112233ccdd")).toBeNull();
  });

  it("Privat: the owner edits their own notes; nobody else", async () => {
    const owner = await createTestUser("ln-privat");
    const space = await ensurePrivatSpace(owner.db);
    const id = await seedDoclessMeeting(space, owner.id);
    m.db = owner.db;
    expect((await read(id)).status).toBe(200);
    expect((await (await read(id)).json()).canEdit).toBe(true);
    expect((await patch(id, { op: "text", id: "n2", text: "Höstfesten blir 7 november" })).status).toBe(200);
    expect(await row(id, "n2")).toMatchObject({ text: "Höstfesten blir 7 november", edited_by: owner.id });
    for (const u of [member, outsider]) {
      m.db = u.db;
      expect((await patch(id, { op: "text", id: "n2", text: "Kapat" })).status).toBe(404);
    }
  });
});
