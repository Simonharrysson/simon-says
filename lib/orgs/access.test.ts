import { describe, expect, it } from "vitest";
import { accessChoices, accessConfirm, accessNeedsConfirm, accessOf, isOrgAccess } from "./access";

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

  it("asks first for every change, with the words for it", () => {
    expect(accessNeedsConfirm("grupper", "alla")).toBe(true);
    expect(accessNeedsConfirm("alla", "grupper")).toBe(true);
    expect(accessNeedsConfirm("alla", "alla")).toBe(false);
    expect(accessConfirm(false, "alla")).toBe("toAlla");
    expect(accessConfirm(true, "alla")).toBe("toAlla");
    expect(accessConfirm(false, "grupper")).toBe("toGrupper");
    expect(accessConfirm(false, "foretag")).toBe("toForetag");
    // A company turning its tree back on: its own words, nothing one way.
    expect(accessConfirm(true, "foretag")).toBe("toTree");
  });

  it("knows its values", () => {
    expect(isOrgAccess("grupper")).toBe(true);
    expect(isOrgAccess("annat")).toBe(false);
  });
});
