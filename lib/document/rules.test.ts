import { describe, expect, it } from "vitest";
import { canEditDocument, canShareDocument, mayTickTask } from "./rules";

describe("canEditDocument", () => {
  it("a member or admin of the org; never a guest or outsider; in Privat only the meeting's owner", () => {
    expect(canEditDocument({ role: "admin", orgKind: "forening", isStarter: false })).toBe(true);
    expect(canEditDocument({ role: "member", orgKind: "foretag", isStarter: false })).toBe(true);
    expect(canEditDocument({ role: null, orgKind: "forening", isStarter: false })).toBe(false);
    expect(canEditDocument({ role: "guest", orgKind: "forening", isStarter: false })).toBe(false);
    expect(canEditDocument({ role: "admin", orgKind: "privat", isStarter: true })).toBe(true);
    expect(canEditDocument({ role: "admin", orgKind: "privat", isStarter: false })).toBe(false);
  });
});

describe("mayTickTask (the one tick rule, shared with Mina uppgifter)", () => {
  const base = { mayEdit: true, live: false, mine: false, assigner: false, isAdmin: false };
  it("while the meeting runs: anyone who may edit", () => {
    expect(mayTickTask({ ...base, live: true })).toBe(true);
    expect(mayTickTask({ ...base, live: true, mayEdit: false })).toBe(false);
  });
  it("after it too (decided 2026-12-03): anyone who may edit, also another member's task; never someone who may not edit", () => {
    expect(mayTickTask(base)).toBe(true);
    expect(mayTickTask({ ...base, isAdmin: true, mayEdit: false })).toBe(false);
    expect(mayTickTask({ ...base, mine: true, mayEdit: false })).toBe(false);
  });
  it("Privat: its owner, always", () => {
    expect(mayTickTask({ ...base, privat: true })).toBe(true);
  });
});

describe("canShareDocument (0094: the read-only link)", () => {
  it("whoever may edit the protocol: a member or admin, never a guest or outsider; in Privat only its owner", () => {
    expect(canShareDocument({ role: "admin", orgKind: "forening", isStarter: false })).toBe(true);
    expect(canShareDocument({ role: "member", orgKind: "foretag", isStarter: false })).toBe(true);
    expect(canShareDocument({ role: null, orgKind: "forening", isStarter: true })).toBe(false);
    expect(canShareDocument({ role: "guest", orgKind: "forening", isStarter: false })).toBe(false);
    expect(canShareDocument({ role: "admin", orgKind: "privat", isStarter: true })).toBe(true);
    expect(canShareDocument({ role: "admin", orgKind: "privat", isStarter: false })).toBe(false);
  });
});
