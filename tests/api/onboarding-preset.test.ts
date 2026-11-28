import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Kom igång's "Vad är ni?" (0073) against the local stack as real signed-in users: the preset is
// saved for an admin, also for an org that has no onboarding row yet (from before 0035: the row is
// made first), and never reported as saved when it wasn't. The org's kind never changes.
const m = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
  getLocale: async () => "sv",
}));

const { presetAction } = await import("@/app/(app)/orgs/[id]/kom-igang/actions");
const row = async (orgId: string) => (await adminClient().from("org_onboarding").select("preset").eq("org_id", orgId).maybeSingle()).data;

describe.skipIf(!hasLocalSupabase)("presetAction (0073)", () => {
  let admin: TestUser;
  let member: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [admin, member] = await Promise.all([createTestUser("preset-adm"), createTestUser("preset-mem")]);
    const r = await createOrg(admin.db, "Vad-är-ni-föreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    await joinOrg(member.db, data!.invite_code as string);
  });

  it("an admin's choice is saved; the org's kind stays", async () => {
    m.db = admin.db;
    expect(await presetAction(orgId, "annat")).toEqual({ ok: true });
    expect(await row(orgId)).toEqual({ preset: "annat" });
    const { data } = await adminClient().from("orgs").select("kind").eq("id", orgId).single();
    expect(data?.kind).toBe("forening");
  });

  it("an org without an onboarding row gets one, with the choice", async () => {
    await adminClient().from("org_onboarding").delete().eq("org_id", orgId);
    expect(await row(orgId)).toBeNull();
    m.db = admin.db;
    expect(await presetAction(orgId, "foretag")).toEqual({ ok: true });
    expect(await row(orgId)).toEqual({ preset: "foretag" });
  });

  it("a member is refused and nothing is made or changed; an unknown preset is refused", async () => {
    await adminClient().from("org_onboarding").delete().eq("org_id", orgId);
    m.db = member.db;
    expect(await presetAction(orgId, "annat")).toMatchObject({ ok: false });
    expect(await row(orgId)).toBeNull();
    m.db = admin.db;
    expect(await presetAction(orgId, "kund")).toMatchObject({ ok: false });
    expect(await row(orgId)).toBeNull();
  });
});
