import { describe, expect, it } from "vitest";
import { canEditDocument, canShareDocument, mayCreateShareLink, mayTickTask } from "./rules";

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

describe("canShareDocument (0092: the read-only link)", () => {
  it("whoever may edit the protocol: a member or admin, never a guest or outsider; in Privat only its owner", () => {
    expect(canShareDocument({ role: "admin", orgKind: "forening", isStarter: false })).toBe(true);
    expect(canShareDocument({ role: "member", orgKind: "foretag", isStarter: false })).toBe(true);
    expect(canShareDocument({ role: null, orgKind: "forening", isStarter: true })).toBe(false);
    expect(canShareDocument({ role: "guest", orgKind: "forening", isStarter: false })).toBe(false);
    expect(canShareDocument({ role: "admin", orgKind: "privat", isStarter: true })).toBe(true);
    expect(canShareDocument({ role: "admin", orgKind: "privat", isStarter: false })).toBe(false);
  });
});

describe("mayCreateShareLink (0092)", () => {
  const base = { mayShare: true, restricted: false, isStarter: false, isAdmin: false };
  it("an open meeting: whoever may share", () => {
    expect(mayCreateShareLink(base)).toBe(true);
    expect(mayCreateShareLink({ ...base, mayShare: false, isAdmin: true })).toBe(false);
  });
  it("a private or group meeting: only who started it or an org admin", () => {
    expect(mayCreateShareLink({ ...base, restricted: true })).toBe(false);
    expect(mayCreateShareLink({ ...base, restricted: true, isStarter: true })).toBe(true);
    expect(mayCreateShareLink({ ...base, restricted: true, isAdmin: true })).toBe(true);
    expect(mayCreateShareLink({ ...base, restricted: true, isStarter: true, mayShare: false })).toBe(false);
  });
});
