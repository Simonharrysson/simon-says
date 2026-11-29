import { describe, expect, it } from "vitest";
import type { GroupRow } from "@/lib/foretag/tree";
import { connectCheck, layoutTree } from "./canvas";
import { asTreeRows, boxMembers, boxName, joinBox, leaveBox, peopleTree } from "./people";
import { labelTeams, ownerOf, ownersOf } from "./teams";

// Simon at the top (group T); Adam and Eva in Simons team (S, head Simon); Bo in Adams team (A).
const groups: GroupRow[] = [
  { id: "T", name: "top", parent_group_id: null, depth: 0, position: 0 },
  { id: "S", name: "team s", parent_group_id: "T", depth: 1, position: 0, head_person_id: "simon" },
  { id: "A", name: "team a", parent_group_id: "S", depth: 2, position: 0, head_person_id: "adam" },
  { id: "X", name: "old", parent_group_id: "T", depth: 1, position: 0, archived_at: "2026-11-27" },
];
const people = [
  { id: "simon", name: "Simon Berg", member_user_id: "u1", group_id: "T" },
  { id: "adam", name: "Adam", member_user_id: null, group_id: "S" },
  { id: "eva", name: "Eva", member_user_id: null, group_id: "S", role: "Kassör" },
  { id: "bo", name: "Bo", member_user_id: "u2", group_id: "A" },
  { id: "olle", name: "Olle", member_user_id: null, group_id: "X" },
];
const members = [
  { userId: "u1", email: "simon@x.se", role: "admin" as const },
  { userId: "u2", email: "bo@x.se", role: "member" as const },
  { userId: "u3", email: "ny@x.se", role: "member" as const },
];

describe("peopleTree: managers read from the groups", () => {
  const tree = peopleTree(people, groups, members, "u2");
  const by = (k: string) => tree.find((p) => p.key === k)!;
  it("the head of your group is your manager; the top group means none", () => {
    expect(by("p:simon")).toMatchObject({ placed: true, managerId: null, admin: true, email: "simon@x.se" });
    expect(by("p:adam")).toMatchObject({ placed: true, managerId: "simon" });
    expect(by("p:eva")).toMatchObject({ managerId: "simon", role: "Kassör" });
    expect(by("p:bo")).toMatchObject({ managerId: "adam", you: true });
  });
  it("an archived group or none: outside the tree; accounts without a row too", () => {
    expect(by("p:olle")).toMatchObject({ placed: false, managerId: null });
    expect(by("u:u3")).toMatchObject({ placed: false, personId: null, name: "ny@x.se" });
  });
  it("as tree rows: one parent per person, depth by reporting line", () => {
    const rows = asTreeRows(tree);
    expect(rows.map((r) => `${r.id}<${r.parent_group_id ?? "-"}:${r.depth}`).sort()).toEqual(["adam<simon:1", "bo<adam:2", "eva<simon:1", "simon<-:0"]);
    // Arrows point down: never a manager under their own report.
    expect(connectCheck(rows, "bo", "simon")).toEqual({ ok: false, reason: "cycle" });
    expect(connectCheck(rows, "eva", "bo")).toEqual({ ok: true, replaces: "adam" });
    // The layout puts reports one row below their manager.
    const pos = layoutTree(rows);
    expect(pos.get("bo")!.y).toBeGreaterThan(pos.get("adam")!.y);
    expect(pos.get("adam")!.y).toBeGreaterThan(pos.get("simon")!.y);
  });
});

describe("teams: never a group name", () => {
  it("genitive of the first name", () => {
    expect(ownerOf("Simon Berg", "sv")).toBe("Simons");
    expect(ownerOf("Jonas", "sv")).toBe("Jonas");
    expect(ownerOf("Simon", "en")).toBe("Simon's");
    expect(ownerOf("Jonas", "en")).toBe("Jonas'");
  });
  it("a group shows as its head's team, the top as the top (a headless group from before 0062 keeps its name)", () => {
    const words = { team: (o: string) => `${o} team`, top: "Högst upp" };
    const out = labelTeams(groups, new Map([["simon", "Simon Berg"], ["adam", "Adam"]]), words, "sv");
    expect(out.map((g) => g.name)).toEqual(["Högst upp", "Simons team", "Adams team", "old"]);
  });
});

// 0075, LiU-like: Simon, Martin and Daniel lead together at the top (one box: team B, first head
// Simon); Hanna and Ivar report to the box; Mia under Hanna, Noa under Ivar.
describe("co-heads: one box, one team", () => {
  const g: GroupRow[] = [
    { id: "T", name: "top", parent_group_id: null, depth: 0, position: 0 },
    { id: "B", name: "team b", parent_group_id: "T", depth: 1, position: 0, head_person_id: "simon", head_ids: ["simon", "martin", "daniel"] },
    { id: "H", name: "team h", parent_group_id: "B", depth: 2, position: 0, head_person_id: "hanna", head_ids: ["hanna"] },
    { id: "I", name: "team i", parent_group_id: "B", depth: 2, position: 0, head_person_id: "ivar" },
  ];
  const ppl = [
    { id: "simon", name: "Simon", member_user_id: "u1", group_id: "T" },
    { id: "martin", name: "Martin", member_user_id: null, group_id: "T" },
    { id: "daniel", name: "Daniel", member_user_id: null, group_id: "T" },
    { id: "hanna", name: "Hanna", member_user_id: null, group_id: "B" },
    { id: "ivar", name: "Ivar", member_user_id: null, group_id: "B" },
    { id: "mia", name: "Mia", member_user_id: null, group_id: "H" },
    { id: "noa", name: "Noa", member_user_id: null, group_id: "I" },
    { id: "ute", name: "Ute", member_user_id: null, group_id: null },
  ];
  const tree = peopleTree(ppl, g, [], "u1");
  const by = (id: string) => tree.find((p) => p.personId === id)!;

  it("every head of the box carries the box (its first head); the team's people report to the box", () => {
    for (const id of ["simon", "martin", "daniel"]) expect(by(id)).toMatchObject({ box: "simon", managerId: null, placed: true });
    expect(by("hanna")).toMatchObject({ managerId: "simon", box: null });
    expect(by("ivar")).toMatchObject({ managerId: "simon", box: null });
    expect(by("mia")).toMatchObject({ managerId: "hanna", box: null });
    expect(boxMembers(tree, "simon").map((p) => p.personId)).toEqual(["simon", "martin", "daniel"]);
  });

  it("as tree rows the box is one row, named after every head; the levels below are unchanged", () => {
    const rows = asTreeRows(tree);
    expect(rows.map((r) => `${r.id}<${r.parent_group_id ?? "-"}:${r.depth}`).sort()).toEqual(["hanna<simon:1", "ivar<simon:1", "mia<hanna:2", "noa<ivar:2", "simon<-:0"]);
    expect(rows.find((r) => r.id === "simon")!.name).toBe("Simon · Martin · Daniel");
    expect(boxName(tree, by("hanna"))).toBe("Hanna");
    // An arrow into the box from below is a cycle, as for a single head.
    expect(connectCheck(rows, "mia", "simon")).toEqual({ ok: false, reason: "cycle" });
  });

  it("a first head who isn't placed hands the box (and the team's people) to the next one", () => {
    const t2 = peopleTree(
      ppl.map((p) => (p.id === "simon" ? { ...p, group_id: null } : p)),
      g,
      [],
      "u1",
    );
    const b = (id: string) => t2.find((p) => p.personId === id)!;
    expect(b("martin").box).toBe("martin");
    expect(b("simon").box).toBeNull();
    expect(b("hanna").managerId).toBe("martin");
  });

  it("leaving: the others keep the box; when the first head leaves, the next takes the team's people", () => {
    const afterDaniel = leaveBox(tree, "daniel");
    expect(afterDaniel.find((p) => p.personId === "daniel")!.box).toBeNull();
    expect(boxMembers(afterDaniel, "simon").map((p) => p.personId)).toEqual(["simon", "martin"]);
    const afterSimon = leaveBox(tree, "simon");
    expect(afterSimon.find((p) => p.personId === "simon")).toMatchObject({ box: null, managerId: null });
    expect(boxMembers(afterSimon, "martin").map((p) => p.personId)).toEqual(["martin", "daniel"]);
    expect(afterSimon.find((p) => p.personId === "hanna")!.managerId).toBe("martin");
    // Two left, one leaves: no box any more.
    const two = leaveBox(afterDaniel, "martin");
    expect(two.find((p) => p.personId === "simon")!.box).toBeNull();
    // Not in a box: nothing changes.
    expect(leaveBox(tree, "hanna")).toBe(tree);
  });

  it("joining: at the other's level and in their box (made when they lead alone)", () => {
    const joined = joinBox(tree, "ute", "hanna");
    expect(joined.find((p) => p.personId === "ute")).toMatchObject({ placed: true, managerId: "simon", box: "hanna" });
    expect(joined.find((p) => p.personId === "hanna")!.box).toBe("hanna");
    // Joining a box by any of its heads joins the box.
    const viaMartin = joinBox(tree, "ivar", "martin");
    expect(viaMartin.find((p) => p.personId === "ivar")).toMatchObject({ box: "simon", managerId: null });
    // Moving from one box to another leaves the first.
    const moved = joinBox(viaMartin, "daniel", "hanna");
    expect(boxMembers(moved, "simon").map((p) => p.personId)).toEqual(["simon", "martin", "ivar"]);
    expect(boxMembers(moved, "hanna").map((p) => p.personId)).toEqual(["hanna", "daniel"]);
  });

  it("the team is named after all its heads (Möte för)", () => {
    const words = { team: (o: string) => `${o} team`, top: "Högst upp" };
    const names = new Map(ppl.map((p) => [p.id, p.name]));
    const out = labelTeams(g, names, words, "sv");
    expect(out.find((x) => x.id === "B")!.name).toBe("Simon, Martin och Daniels team");
    expect(out.find((x) => x.id === "H")!.name).toBe("Hannas team");
    expect(labelTeams(g, names, words, "en").find((x) => x.id === "B")!.name).toBe("Simon, Martin, and Daniel's team");
    expect(ownersOf(["Anna Berg"], "sv")).toBe("Annas");
  });
});
