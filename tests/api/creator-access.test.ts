import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg, leaveOrg, removeMember, setMemberRole } from "@/lib/db/orgs";

// The org routes for a creator who left or was removed (0107): every one answers as it does for
// any outsider, never with the förening's data or a different refusal that says it exists.
// Real signed-in users on the local stack; fictional data.

const m = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => m.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/google/drive-account", async (orig) => ({ ...(await orig<object>()), orgDriveAccount: async () => null, setOrgDriveFolder: async () => {} }));

const invites = await import("@/app/api/orgs/[id]/invites/route");
const jobs = await import("@/app/api/orgs/[id]/history/jobs/route");
const forbered = await import("@/app/api/orgs/[id]/forbered/route");
const folder = await import("@/app/api/orgs/[id]/meeting-folder/route");
const logoOriginal = await import("@/app/api/orgs/[id]/logo/original/route");
const orgRoute = await import("@/app/api/orgs/[id]/route");

const req = (method: string, body?: unknown) =>
  new NextRequest("https://x.test", { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!hasLocalSupabase)("org routes for a creator who is no longer a member", () => {
  let creator: TestUser;
  let heir: TestUser;
  let outsider: TestUser;
  const orgs: Record<"left" | "removed", { id: string; name: string }> = {} as never;

  beforeAll(async () => {
    [creator, heir, outsider] = await Promise.all([createTestUser("rt-creator"), createTestUser("rt-heir"), createTestUser("rt-outsider")]);
    for (const how of ["left", "removed"] as const) {
      const name = `Ruttföreningen ${how}`;
      const r = await createOrg(creator.db, name);
      if (!r.ok) throw new Error("org");
      const code = (await adminClient().from("orgs").select("invite_code").eq("id", r.id).single()).data!.invite_code as string;
      expect(await joinOrg(heir.db, code)).toBe(r.id);
      expect(await setMemberRole(creator.db, r.id, heir.id, "admin")).toBe("ok");
      if (how === "left") expect(await leaveOrg(creator.db, r.id)).toBe("removed");
      else expect(await removeMember(heir.db, r.id, creator.id)).toBe("removed");
      orgs[how] = { id: r.id, name };
    }
  });

  /** Every route's status for `user` on `orgId`. */
  async function statuses(user: TestUser, orgId: string, name: string): Promise<Record<string, number>> {
    m.db = user.db;
    return {
      invites: (await invites.GET(req("GET"), params(orgId))).status,
      historyJobs: (await jobs.GET(req("GET"), params(orgId))).status,
      forbered: (await forbered.PUT(req("PUT", { date: "2030-01-01", items: [] }), params(orgId))).status,
      meetingFolder: (await folder.POST(req("POST", { folderId: "folderAAAA1111" }), params(orgId))).status,
      logoOriginal: (await logoOriginal.GET(req("GET"), params(orgId))).status,
      delete: (await orgRoute.DELETE(req("DELETE", { confirmName: name }), params(orgId))).status,
    };
  }

  for (const how of ["left", "removed"] as const) {
    it(`${how}: the old creator gets exactly what an outsider gets (404), and nothing is deleted`, async () => {
      const { id, name } = orgs[how];
      const asOutsider = await statuses(outsider, id, name);
      expect(Object.values(asOutsider).every((s) => s === 404)).toBe(true);
      expect(await statuses(creator, id, name)).toEqual(asOutsider);
      const { data } = await adminClient().from("orgs").select("id").eq("id", id);
      expect(data).toHaveLength(1);
    });
  }

  it("the member who took over still reaches the admin routes", async () => {
    m.db = heir.db;
    expect((await invites.GET(req("GET"), params(orgs.left.id))).status).toBe(200);
    expect((await jobs.GET(req("GET"), params(orgs.left.id))).status).toBe(200);
  });
});
