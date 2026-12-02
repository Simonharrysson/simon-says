import { describe, expect, it } from "vitest";
import { canEditDocument, mayTickTask } from "./rules";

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
  it("after it: the owner, whoever gave it to Claude, or an admin; not another member", () => {
    expect(mayTickTask(base)).toBe(false);
    expect(mayTickTask({ ...base, mine: true })).toBe(true);
    expect(mayTickTask({ ...base, assigner: true })).toBe(true);
    expect(mayTickTask({ ...base, isAdmin: true })).toBe(true);
    expect(mayTickTask({ ...base, isAdmin: true, mayEdit: false })).toBe(false);
  });
  it("Privat: its owner, always", () => {
    expect(mayTickTask({ ...base, privat: true })).toBe(true);
  });
});
