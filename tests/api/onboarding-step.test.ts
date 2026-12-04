import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, isLinkedIn, joinOrg, listPeople, nameCreator } from "@/lib/db/orgs";

// Kom igång after the 2026-11-29 walkthrough, against the local stack as real signed-in users
// (fictional föreningar and names):
// - bug 1: a new förening's creator is on the board list by their Google name, linked to them;
// - bug 2: "done" is the server's word: a step whose thing isn't done is recorded as skipped;
// - bug 3: Klar on the last step finishes the guide (completed_at), with steps left unhandled, and
//   a förening with Google Docs gets the Veckomöte the old "Så brukar ni ha möten" step set.
const m = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getLocale: async () => "sv",
}));

const { stepAction } = await import("@/app/(app)/orgs/[id]/kom-igang/actions");
const { orgDefaultFormat } = await import("@/lib/formats/store");
const row = async (orgId: string) =>
  (await adminClient().from("org_onboarding").select("done, skipped, completed_at").eq("org_id", orgId).single()).data as { done: string[]; skipped: string[]; completed_at: string | null };

describe.skipIf(!hasLocalSupabase)("Kom igång steps (walkthrough 2026-11-29)", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("step-adm"), createTestUser("step-mem")]);
    const r = await createOrg(admin.db, "Stegföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    await joinOrg(member.db, data!.invite_code as string);
  });

  it("bug 1: the creator is named on the board from their Google name and linked (no 'Namn saknas', no 'Välj ditt namn')", async () => {
    expect(await nameCreator(admin.db, orgId, { id: admin.id, email: admin.email, user_metadata: { full_name: "Alva Exempelsson" } })).toBe(true);
    const people = await listPeople(admin.db, orgId);
    expect(people.find((p) => p.member_user_id === admin.id)?.name).toBe("Alva Exempelsson");
    expect(await isLinkedIn(admin.db, orgId, admin.id)).toBe(true);
    // Not a self link: the admin's list shows no "Nyss kopplad / Det stämmer inte" on their own row.
    const { data } = await adminClient().from("people").select("self_linked_at").eq("org_id", orgId).eq("member_user_id", admin.id).single();
    expect(data?.self_linked_at).toBeNull();
    // Only an admin can: a member's call is refused and adds nothing.
    expect(await nameCreator(member.db, orgId, { id: member.id, email: member.email, user_metadata: {} })).toBe(false);
    expect((await listPeople(admin.db, orgId)).filter((p) => p.member_user_id === member.id)).toHaveLength(0);
  });

  it("bug 2: Fortsätt on Kalender without a connected calendar is hoppades över; Styrelsen with only the admin's own name too", async () => {
    m.db = admin.db;
    expect(await stepAction(orgId, "kalender", "done")).toEqual({ ok: true, how: "skipped" });
    expect(await stepAction(orgId, "styrelsen", "done")).toEqual({ ok: true, how: "skipped" });
    expect(await stepAction(orgId, "namn", "done")).toEqual({ ok: true, how: "done" });
    // Retired steps are no step of this guide any more: refused, nothing saved.
    expect(await stepAction(orgId, "ai", "done")).toMatchObject({ ok: false });
    const r = await row(orgId);
    expect(r.done).toEqual(["namn"]);
    expect(r.skipped).toEqual(["styrelsen", "kalender"]);
    expect(r.done).not.toContain("ai");
  });

  it("bug 2: Styrelsen is klart once someone besides the admin is on the list", async () => {
    m.db = admin.db;
    await admin.db.rpc("add_board_person", { p_org_id: orgId, p_name: "Bo Exempel", p_role: "Kassör", p_email: "", p_member_user_id: null });
    expect(await stepAction(orgId, "styrelsen", "done")).toEqual({ ok: true, how: "done" });
  });

  it("bug 3: Klar on the last step finishes the guide with steps left, and sets Veckomöte", async () => {
    m.db = admin.db;
    expect((await orgDefaultFormat(admin.db, orgId)).id).toBeNull();
    // Kalender is the last step (old notes retired); not connected, so skipped, and Klar finishes.
    // Mötesdokument (retired with PR D) is never handled.
    expect(await stepAction(orgId, "kalender", "done", { finish: true })).toEqual({ ok: true, how: "skipped" });
    const r = await row(orgId);
    expect(r.completed_at).not.toBeNull();
    expect(r.done).not.toContain("mapp");
    expect(r.skipped).not.toContain("mapp");
    expect((await orgDefaultFormat(admin.db, orgId)).profile.kind).toBe("veckomote");
  });

  it("an org that chose Ladda upp before PR D also gets Veckomöte at Klar (the format shapes the Simon Says document)", async () => {
    const r = await createOrg(admin.db, "Uppladdningsföreningen");
    if (!r.ok) throw new Error("org");
    await adminClient().from("orgs").update({ doc_mode: "simon_says" }).eq("id", r.id);
    m.db = admin.db;
    expect(await stepAction(r.id, "kalender", "skipped", { finish: true })).toEqual({ ok: true, how: "skipped" });
    expect((await row(r.id)).completed_at).not.toBeNull();
    expect((await orgDefaultFormat(admin.db, r.id)).profile.kind).toBe("veckomote");
  });

  it("a member can't mark steps", async () => {
    m.db = member.db;
    expect(await stepAction(orgId, "mapp", "done")).toMatchObject({ ok: false });
  });
});
