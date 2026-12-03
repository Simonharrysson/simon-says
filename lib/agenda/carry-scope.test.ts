import { describe, expect, it } from "vitest";
import { carriesImports, carryScope } from "./carry-scope";

// The one carry rule the start and Förbered möte's preview share (0096).

describe("carryScope", () => {
  const base = { tree: false, company: false, groupId: null, private: false, customerId: null };
  it("no tree: every meeting (a Företag per customer); imports only into a whole-org meeting", () => {
    expect(carryScope(base)).toBeNull();
    expect(carryScope({ ...base, company: true })).toEqual({ customerId: null });
    expect(carryScope({ ...base, company: true, customerId: "c1" })).toEqual({ customerId: "c1" });
    expect(carriesImports(null)).toBe(true);
    expect(carriesImports({ customerId: "c1" })).toBe(false);
  });
  it("the tree: the group's own (or the whole org's), never a Privat möte", () => {
    expect(carryScope({ ...base, tree: true })).toEqual({ groupId: null });
    expect(carryScope({ ...base, tree: true, groupId: "g1" })).toEqual({ groupId: "g1" });
    expect(carryScope({ ...base, tree: true, company: true, groupId: "g1" })).toEqual({ groupId: "g1", customerId: null });
    expect(carryScope({ ...base, tree: true, private: true })).toBe("none");
    expect(carriesImports("none")).toBe(false);
    expect(carriesImports({ groupId: "g1" })).toBe(false);
    expect(carriesImports({ groupId: null })).toBe(true);
  });
});
