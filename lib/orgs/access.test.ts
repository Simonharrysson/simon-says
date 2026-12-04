import { describe, expect, it } from "vitest";
import { accessChoices, accessNeedsConfirm, accessOf, isOrgAccess } from "./access";

describe("Vem ser vilka möten? (0100)", () => {
  it("is derived from the kind and the tree switch", () => {
    expect(accessOf({ kind: "forening", groups_enabled: false })).toBe("alla");
    expect(accessOf({ kind: "forening", groups_enabled: true })).toBe("grupper");
    expect(accessOf({ kind: "annat", groups_enabled: true })).toBe("grupper");
    expect(accessOf({ kind: "annat", groups_enabled: false })).toBe("alla");
    expect(accessOf({ kind: "foretag", groups_enabled: true })).toBe("foretag");
    // A company that turned its tree off: everyone sees every non-private meeting, and says so.
    expect(accessOf({ kind: "foretag", groups_enabled: false })).toBe("alla");
    expect(accessOf({})).toBe("alla");
  });

  it("the test choice only for the allow-list; a Företag keeps only its tree switch", () => {
    expect(accessChoices(false, false)).toEqual(["alla", "grupper"]);
    expect(accessChoices(false, true)).toEqual(["alla", "grupper", "foretag"]);
    expect(accessChoices(true, true)).toEqual(["alla", "foretag"]);
    expect(accessChoices(true, false)).toEqual(["alla", "foretag"]);
  });

  it("asks first before opening meetings or the one-way move", () => {
    expect(accessNeedsConfirm(false, "grupper", "alla")).toBe(true);
    expect(accessNeedsConfirm(true, "foretag", "alla")).toBe(true);
    expect(accessNeedsConfirm(false, "alla", "foretag")).toBe(true);
    expect(accessNeedsConfirm(false, "grupper", "foretag")).toBe(true);
    // A company's tree on again: nobody sees more, nothing one way.
    expect(accessNeedsConfirm(true, "alla", "foretag")).toBe(false);
    expect(accessNeedsConfirm(false, "alla", "grupper")).toBe(false);
    expect(accessNeedsConfirm(false, "alla", "alla")).toBe(false);
    // Members without an admin-linked name would see only their own: asked first.
    expect(accessNeedsConfirm(false, "alla", "grupper", 2)).toBe(true);
    expect(accessNeedsConfirm(true, "alla", "foretag", 1)).toBe(true);
    expect(accessNeedsConfirm(false, "grupper", "foretag", 0)).toBe(true);
  });

  it("knows its values", () => {
    expect(isOrgAccess("grupper")).toBe(true);
    expect(isOrgAccess("annat")).toBe(false);
  });
});
