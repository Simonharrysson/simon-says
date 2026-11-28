import { describe, expect, it } from "vitest";
import { ORG_PRESETS, isOrgPreset, orgModules, orgWording, presetFor, presetOfKind, switchableModules } from "./modules";

describe("presetFor", () => {
  it("förening: stadgar, guests and the status page; no tree, no customers", () => {
    expect(presetFor("forening")).toEqual({ tree: false, customers: false, stadgar: true, guestInvites: true, statusPage: true });
  });

  it("företag and annat: the tree on (privacy); no stadgar, no guests, not on the status page", () => {
    for (const p of ["foretag", "annat"] as const) {
      expect(presetFor(p)).toEqual({ tree: true, customers: false, stadgar: false, guestInvites: false, statusPage: false });
    }
  });

  it("Kunder is off by default everywhere", () => {
    for (const p of ORG_PRESETS) expect(presetFor(p).customers).toBe(false);
  });

  it("a copy each time (a caller can't change the preset)", () => {
    const a = presetFor("forening");
    a.tree = true;
    expect(presetFor("forening").tree).toBe(false);
  });

  it("presetOfKind and isOrgPreset", () => {
    expect(presetOfKind("foretag")).toBe("foretag");
    expect(presetOfKind("annat")).toBe("annat");
    expect(presetOfKind("forening")).toBe("forening");
    expect(presetOfKind(undefined)).toBe("forening");
    expect(isOrgPreset("annat")).toBe(true);
    expect(isOrgPreset("privat")).toBe(false);
  });
});

describe("orgModules (what an org has)", () => {
  it("reads the stored switches", () => {
    expect(orgModules({ kind: "foretag", groups_enabled: false, customers_enabled: true })).toMatchObject({ tree: false, customers: true });
    expect(orgModules({ kind: "forening", groups_enabled: true, customers_enabled: false, stadgar_enabled: false })).toMatchObject({ tree: true, customers: false, stadgar: false });
  });

  it("a row without the columns gets its kind's preset (today's behaviour)", () => {
    expect(orgModules({ kind: "foretag" })).toMatchObject({ tree: true, customers: false, stadgar: false });
    expect(orgModules({ kind: "forening" })).toMatchObject({ tree: false, customers: false, stadgar: true, guestInvites: true, statusPage: false });
    expect(orgModules(null)).toMatchObject({ tree: false, stadgar: true });
  });

  it("stadgar, guests and the status page are a förening's only, whatever a column says", () => {
    const company = orgModules({ kind: "foretag", stadgar_enabled: true, invite_attendees: true, show_on_status: true });
    expect(company).toMatchObject({ stadgar: false, guestInvites: false, statusPage: false });
    const annat = orgModules({ kind: "annat", stadgar_enabled: true, invite_attendees: true, show_on_status: true });
    expect(annat).toMatchObject({ stadgar: false, guestInvites: false, statusPage: false });
    expect(orgModules({ kind: "forening", invite_attendees: false, show_on_status: true })).toMatchObject({ guestInvites: false, statusPage: true });
  });

  it("Privat has none", () => {
    expect(orgModules({ kind: "privat", groups_enabled: true, customers_enabled: true })).toEqual({ tree: false, customers: false, stadgar: false, guestInvites: false, statusPage: false });
  });
});

describe("switches and words", () => {
  it("Funktioner: Kunder and the tree for everyone, stadgar for a förening", () => {
    expect(switchableModules("forening")).toEqual(["customers", "tree", "stadgar"]);
    expect(switchableModules("foretag")).toEqual(["customers", "tree"]);
    expect(switchableModules("annat")).toEqual(["customers", "tree"]);
  });

  it("a förening's board, everyone else's team", () => {
    expect(orgWording("forening")).toBe("forening");
    expect(orgWording("foretag")).toBe("team");
    expect(orgWording("annat")).toBe("team");
  });
});
