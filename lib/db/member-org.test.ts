import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { asMember, memberOrg } from "./orgs";
import type { OrgRow } from "./types";

// Membership, not a readable org row, opens an org (0107): the gate the org page and the org
// routes ask before any service-role read. Stub client, no database.

const ORG = { id: "11111111-1111-4111-8111-111111111111", name: "Testföreningen", kind: "forening" } as OrgRow;

/** A client whose `orgs` read returns `org` and whose `org_members` read returns `role`. */
function stub(org: OrgRow | null, role: "admin" | "member" | null): SupabaseClient {
  const rows: Record<string, unknown> = { orgs: org, org_members: role ? { role } : null };
  return {
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

describe("asMember", () => {
  it("needs both the org and a role", () => {
    expect(asMember(ORG, "member")).toEqual({ org: ORG, role: "member" });
    expect(asMember(ORG, null)).toBeNull();
    expect(asMember(null, "admin")).toBeNull();
    expect(asMember(null, null)).toBeNull();
  });
});

describe("memberOrg", () => {
  it("a readable org row without a membership row is no access (a creator who left)", async () => {
    expect(await memberOrg(stub(ORG, null), ORG.id, "u1")).toBeNull();
  });

  it("a member gets the org and their role", async () => {
    expect(await memberOrg(stub(ORG, "admin"), ORG.id, "u1")).toEqual({ org: ORG, role: "admin" });
  });

  it("an org the viewer cannot read is no access", async () => {
    expect(await memberOrg(stub(null, "member"), ORG.id, "u1")).toBeNull();
  });
});
