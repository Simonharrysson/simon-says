import { describe, expect, it } from "vitest";
import { canRead, defaultAudience, goalTierFor, historyTier, isGoalTier, parseAudience, viewerFilter } from "./audience";

describe("import audience (0082)", () => {
  it("defaults to Bara jag with the tree on, else Alla i organisationen", () => {
    expect(defaultAudience(true)).toBe("me");
    expect(defaultAudience(false)).toBe("org");
  });

  it("accepts only the three picks", () => {
    expect(parseAudience("me")).toBe("me");
    expect(parseAudience("admins")).toBe("admins");
    expect(parseAudience("org")).toBe("org");
    for (const bad of ["world", "", null, undefined, 1, ["org"]]) expect(parseAudience(bad)).toBeNull();
  });

  const admin = { userId: "11111111-1111-4111-8111-111111111111", isAdmin: true };
  const member = { userId: "22222222-2222-4222-8222-222222222222", isAdmin: false };

  it("reads as RLS does: Bara jag only the importer, Admins the admins, Alla everyone, legacy by the tree", () => {
    const mine = { audience: "me", imported_by: member.userId };
    expect(canRead(mine, member, true)).toBe(true);
    expect(canRead(mine, admin, true)).toBe(false);
    expect(canRead({ audience: "admins", imported_by: null }, member, false)).toBe(false);
    expect(canRead({ audience: "admins", imported_by: null }, admin, false)).toBe(true);
    expect(canRead({ audience: "org", imported_by: null }, member, true)).toBe(true);
    expect(canRead({ audience: null, imported_by: null }, member, true)).toBe(false);
    expect(canRead({ audience: null, imported_by: null }, member, false)).toBe(true);
    expect(canRead({ audience: null, imported_by: null }, admin, true)).toBe(true);
  });

  it("derived outputs take the most specific tier of their inputs", () => {
    expect(historyTier([{ audience: "org" }, { audience: "me" }], member, false)).toBe(`user:${member.userId}`);
    expect(historyTier([{ audience: "org" }, { audience: "admins" }], admin, false)).toBe("admins");
    expect(historyTier([{ audience: null }], admin, true)).toBe("admins");
    expect(historyTier([{ audience: null }, { audience: "org" }], member, false)).toBe("alla");
  });

  it("a viewer reads their own tier, else admins (if admin), else alla", () => {
    const tiers = ["alla", "admins", `user:${admin.userId}`];
    expect(goalTierFor(tiers, admin)).toBe(`user:${admin.userId}`);
    expect(goalTierFor(["alla", "admins"], admin)).toBe("admins");
    expect(goalTierFor(tiers, member)).toBe("alla");
    // A user tier holds Admins-derived content: never for a non-admin (a demoted admin).
    expect(goalTierFor([`user:${member.userId}`, "admins"], member)).toBe("alla");
    expect(goalTierFor([], admin)).toBe("alla");
    // A shared artefact: the whole org's set only.
    expect(goalTierFor(tiers, null)).toBe("alla");
  });

  it("a shared artefact reads only what every member reads", () => {
    expect(canRead({ audience: "org", imported_by: null }, null, true)).toBe(true);
    expect(canRead({ audience: "admins", imported_by: null }, null, false)).toBe(false);
    expect(canRead({ audience: "me", imported_by: admin.userId }, null, false)).toBe(false);
    expect(canRead({ audience: null, imported_by: null }, null, false)).toBe(true);
    expect(canRead({ audience: null, imported_by: null }, null, true)).toBe(false);
    expect(viewerFilter(null, true)).toBe("audience.eq.org");
    expect(historyTier([{ audience: "me" }], null, false)).toBe("alla");
  });

  it("only valid tiers and a filter that never takes a non-uuid", () => {
    expect(isGoalTier("alla")).toBe(true);
    expect(isGoalTier(`user:${admin.userId}`)).toBe(true);
    expect(isGoalTier("user:x),audience.eq.me")).toBe(false);
    expect(() => viewerFilter({ userId: "x),or(", isAdmin: false }, true)).toThrow();
    expect(viewerFilter(member, true)).toBe(`audience.eq.org,and(audience.eq.me,imported_by.eq.${member.userId})`);
  });
});
