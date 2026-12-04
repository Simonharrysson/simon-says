import { describe, expect, it } from "vitest";
import { accessChoices, accessNeedsConfirm, accessOf, isOrgAccess } from "./access";

describe("Vem ser vilka möten? (0098)", () => {
  it("is derived from the kind and the tree switch", () => {
    expect(accessOf({ kind: "forening", groups_enabled: false })).toBe("alla");
    expect(accessOf({ kind: "forening", groups_enabled: true })).toBe("grupper");
    expect(accessOf({ kind: "annat", groups_enabled: true })).toBe("grupper");
    expect(accessOf({ kind: "annat", groups_enabled: false })).toBe("alla");
    expect(accessOf({ kind: "foretag", groups_enabled: false })).toBe("foretag");
    expect(accessOf({ kind: "foretag", groups_enabled: true })).toBe("foretag");
    expect(accessOf({})).toBe("alla");
  });

  it("the test choice only for the allow-list; a Företag never goes back", () => {
    expect(accessChoices("alla", false)).toEqual(["alla", "grupper"]);
    expect(accessChoices("grupper", true)).toEqual(["alla", "grupper", "foretag"]);
    expect(accessChoices("foretag", true)).toEqual(["foretag"]);
    expect(accessChoices("foretag", false)).toEqual(["foretag"]);
  });

  it("asks first before opening meetings or a one-way change", () => {
    expect(accessNeedsConfirm("grupper", "alla")).toBe(true);
    expect(accessNeedsConfirm("alla", "foretag")).toBe(true);
    expect(accessNeedsConfirm("grupper", "foretag")).toBe(true);
    expect(accessNeedsConfirm("alla", "grupper")).toBe(false);
    expect(accessNeedsConfirm("alla", "alla")).toBe(false);
  });

  it("knows its values", () => {
    expect(isOrgAccess("grupper")).toBe(true);
    expect(isOrgAccess("annat")).toBe(false);
  });
});
