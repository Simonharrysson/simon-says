import { describe, expect, it } from "vitest";
import { ownerLabel, resolveOwner, resolveOwners, soleOwner, validRole } from "./roles";

describe("validRole", () => {
  it("cleans and accepts", () => {
    expect(validRole(" Kassör ")).toBe("Kassör");
    expect(validRole("PR & Event")).toBe("PR & Event");
    expect(validRole("Vice  ordförande")).toBe("Vice ordförande");
  });
  it("rejects bad input; empty clears", () => {
    expect(validRole("a".repeat(41))).toBeNull();
    expect(validRole("Kassör: x")).toBeNull();
    expect(validRole("a b c d e")).toBeNull();
    expect(validRole("")).toBeNull();
    expect(validRole(5)).toBeNull();
  });
});

describe("ownerLabel", () => {
  const anna = { name: "Anna Berg", role: "Kassör" };
  it("uses role only when grouping by role", () => {
    expect(ownerLabel(anna, "Anna", "role")).toBe("Kassör");
    expect(ownerLabel(anna, "Anna", "person")).toBe("Anna Berg");
    expect(ownerLabel({ name: "Anna Berg" }, "Anna", "role")).toBe("Anna Berg");
    expect(ownerLabel(null, "Anna", "role")).toBe("Anna");
  });
});

describe("resolveOwner", () => {
  const people = [
    { id: "p1", name: "Anna Berg", role: "Kassör" },
    { id: "p2", name: "Olle Ek", role: "Sekreterare" },
    { id: "p3", name: "Eva Lind", role: "Ordförande" },
  ];
  it("matches names, first names and roles", () => {
    expect(resolveOwner("anna berg", people)?.id).toBe("p1");
    expect(resolveOwner("Olle", people)?.id).toBe("p2");
    expect(resolveOwner("kassören", people)?.id).toBe("p1");
    expect(resolveOwner("sekreteraren", people)?.id).toBe("p2");
    expect(resolveOwner("ordföranden", people)?.id).toBe("p3");
    expect(resolveOwner("Kassör", people)?.id).toBe("p1");
  });
  it("matches the definite form of an -ansvarig role, and still ordförande / sekreterare", () => {
    const ansvariga = [
      { id: "pr", name: "Sam Carter", role: "PR-ansvarig" },
      { id: "ev", name: "Fatima Rahimi", role: "Eventansvarig" },
      { id: "ordf", name: "Maja Holm", role: "Ordförande" },
      { id: "sekr", name: "Elin Sjöberg", role: "Sekreterare" },
    ];
    expect(resolveOwner("PR-ansvarige", ansvariga)?.id).toBe("pr");
    expect(resolveOwner("eventansvarige", ansvariga)?.id).toBe("ev");
    expect(resolveOwner("PR-ansvarig", ansvariga)?.id).toBe("pr");
    expect(resolveOwner("ordförande", ansvariga)?.id).toBe("ordf");
    expect(resolveOwner("ordföranden", ansvariga)?.id).toBe("ordf");
    expect(resolveOwner("sekreterare", ansvariga)?.id).toBe("sekr");
    expect(resolveOwner("sekreteraren", ansvariga)?.id).toBe("sekr");
  });
  it("is null when ambiguous or unknown", () => {
    expect(resolveOwner("Anna", [...people, { id: "p4", name: "Anna Ek" }])).toBeNull();
    expect(resolveOwner("Pelle", people)).toBeNull();
    expect(resolveOwner("", people)).toBeNull();
  });
});

describe("resolveOwners: every person a shared owner text names", () => {
  // Invented people. Two Idas: "Ida" alone names nobody.
  const people = [
    { id: "p-karin", name: "Karin Holm", role: "Kassör" },
    { id: "p-nils", name: "Nils Ek", role: "PR & Event" },
    { id: "p-ida1", name: "Ida Lund" },
    { id: "p-ida2", name: "Ida Sjö" },
    { id: "p-tor", name: "Tor Vik", role: "Ordförande" },
  ];
  const ids = (text: string) => resolveOwners(text, people).map((p) => p.id);

  it("one owner: the same person resolveOwner finds", () => {
    expect(ids("Karin Holm")).toEqual(["p-karin"]);
    expect(ids("kassören")).toEqual(["p-karin"]);
    // A role with "&" in it is one owner, not two.
    expect(ids("PR & Event")).toEqual(["p-nils"]);
  });

  it("several owners joined by och / and / & / , / +", () => {
    expect(ids("Karin Holm och Nils Ek")).toEqual(["p-karin", "p-nils"]);
    expect(ids("Karin and Tor")).toEqual(["p-karin", "p-tor"]);
    expect(ids("Karin, Nils och Tor Vik")).toEqual(["p-karin", "p-nils", "p-tor"]);
    expect(ids("Karin & Tor")).toEqual(["p-karin", "p-tor"]);
    expect(ids("Karin + Tor")).toEqual(["p-karin", "p-tor"]);
    expect(ids("Ordföranden och kassören")).toEqual(["p-tor", "p-karin"]);
    // Someone who is not in the people list doesn't stop the others counting.
    expect(ids("Gösta och Karin Holm")).toEqual(["p-karin"]);
    // The same person twice counts once.
    expect(ids("Karin och Karin Holm")).toEqual(["p-karin"]);
  });

  it("a name that matches several people counts for nobody", () => {
    expect(ids("Ida")).toEqual([]);
    expect(ids("Ida och Karin")).toEqual(["p-karin"]);
    expect(ids("Ida Lund och Ida")).toEqual(["p-ida1"]);
  });

  it("no partial or fuzzy names, and 'or' is not a shared owner", () => {
    expect(ids("Karin Holmberg och Nils")).toEqual(["p-nils"]);
    expect(ids("Kar och Ni")).toEqual([]);
    expect(ids("Karin eller Tor")).toEqual([]);
    expect(ids("Karin or Tor")).toEqual([]);
    // A slash is as often "either" as "both": not a shared owner.
    expect(ids("Karin/Tor")).toEqual([]);
    // A comma is always a list (pinned): "Nils, kassören" is Nils and the Kassör.
    expect(ids("Nils, kassören")).toEqual(["p-nils", "p-karin"]);
    expect(ids("Karinoch Tor")).toEqual([]);
    expect(ids("")).toEqual([]);
    expect(ids(" och ")).toEqual([]);
  });

  it("security L1: a person named or titled after the joined text never takes a shared task (alone or at all)", () => {
    // Any member may edit names and roles (0050): someone sets theirs to the very owner text.
    const withRole = [...people, { id: "p-mallory", name: "Mallory Lind", role: "Nils Ek och Karin" }];
    expect(resolveOwners("Nils Ek och Karin", withRole).map((p) => p.id)).toEqual(["p-nils", "p-karin"]);
    const withName = [...people, { id: "p-mallory", name: "Nils Ek och Karin Holm" }];
    expect(resolveOwners("Nils Ek och Karin Holm", withName).map((p) => p.id)).toEqual(["p-nils", "p-karin"]);
    // The same with "&" (a role may hold one): two readings of one part, so nobody, never Mallory alone.
    const withAmp = [...people, { id: "p-mallory", name: "Mallory Lind", role: "Nils & Karin" }];
    expect(resolveOwners("Nils & Karin", withAmp).map((p) => p.id)).toEqual([]);
    expect(resolveOwners("Nils & Karin och Tor", withAmp).map((p) => p.id)).toEqual(["p-tor"]);
  });

  it("security L2: '&'/'+' split only a part that names nobody whole; a part with two readings names nobody", () => {
    const withEvent = [...people, { id: "p-eva", name: "Eva Berg", role: "Event" }];
    // "PR & Event" is Nils's role; "Event" is Eva's: never Eva's task.
    expect(resolveOwners("PR & Event och Karin", withEvent).map((p) => p.id)).toEqual(["p-karin"]);
    // Without a second reading the role stays one owner.
    expect(resolveOwners("PR & Event och Karin", people).map((p) => p.id)).toEqual(["p-nils", "p-karin"]);
    expect(resolveOwners("PR & Event", people).map((p) => p.id)).toEqual(["p-nils"]);
  });
});

describe("a real role with 'och' (regression) and soleOwner", () => {
  const people = [
    { id: "p-nils", name: "Nils Ek" },
    { id: "p-karin", name: "Karin Holm" },
    { id: "p-vera", name: "Vera Nord", role: "Kultur och fritid" },
    { id: "p-mallory", name: "Mallory Lind", role: "Nils Ek och Karin" },
    { id: "p-pr", name: "Per Ros", role: "PR & Event" },
  ];
  it("resolveOwners: a role that is the whole text counts when no part names anyone; the takeover stays blocked", () => {
    expect(resolveOwners("Kultur och fritid", people).map((p) => p.id)).toEqual(["p-vera"]);
    expect(resolveOwners("kultur  och FRITID", people).map((p) => p.id)).toEqual(["p-vera"]);
    expect(resolveOwners("Nils Ek och Karin", people).map((p) => p.id)).toEqual(["p-nils", "p-karin"]);
  });
  it("soleOwner: one person only when the text names one; a shared text is nobody's alone", () => {
    expect(soleOwner("Nils Ek", people)?.id).toBe("p-nils");
    expect(soleOwner("Kultur och fritid", people)?.id).toBe("p-vera");
    expect(soleOwner("PR & Event", people)?.id).toBe("p-pr");
    expect(soleOwner("Nils Ek och Karin", people)).toBeNull();
    expect(soleOwner("Gösta och Karin", people)).toBeNull();
    expect(soleOwner("Nils & Karin", people)).toBeNull();
    expect(soleOwner("Ingen alls", people)).toBeNull();
  });
});

describe("the whole-text exception needs parts that name nobody at all, even ambiguously (security leftover 1)", () => {
  const people = [
    { id: "p-ida1", name: "Ida Lund" },
    { id: "p-ida2", name: "Ida Sjö" },
    { id: "p-mallory", name: "Mallory Lind", role: "Ida och Ida" },
    { id: "p-trudy", name: "Trudy Berg", role: "Ida och Gösta" },
    { id: "p-vera", name: "Vera Nord", role: "Kultur och fritid" },
  ];
  it("a member titled after a text whose parts are an ambiguous first name never takes it", () => {
    expect(resolveOwners("Ida och Ida", people)).toEqual([]);
    expect(resolveOwners("Ida och Gösta", people)).toEqual([]);
    expect(soleOwner("Ida och Ida", people)).toBeNull();
    expect(soleOwner("Ida och Gösta", people)).toBeNull();
    expect(soleOwner("Ida & Gösta", [...people, { id: "p-amp", name: "Amp Ek", role: "Ida & Gösta" }])).toBeNull();
  });
  it("a role with 'och' whose parts name nobody still counts", () => {
    expect(resolveOwners("Kultur och fritid", people).map((p) => p.id)).toEqual(["p-vera"]);
    expect(soleOwner("Kultur och fritid", people)?.id).toBe("p-vera");
  });
});

