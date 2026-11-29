import { describe, expect, it } from "vitest";
import { currentOrgId, switcherTabs, switchHref } from "./switch";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const admin = { id: B, tabs: switcherTabs({ customers: false, tree: false, isAdmin: true }) };
const member = { id: B, tabs: switcherTabs({ customers: false, tree: false, isAdmin: false }) };
const company = { id: B, tabs: switcherTabs({ customers: true, tree: true, isAdmin: false }) };
const from = (search: string, pathname = `/orgs/${A}`) => ({ pathname, search });

describe("switchHref", () => {
  it("keeps Inställningar and its section when the user is admin in the target", () => {
    expect(switchHref(admin, from("?flik=installningar&del=moten"))).toBe(`/orgs/${B}?flik=installningar&del=moten`);
  });

  it("falls back to the default tab when the user is not admin in the target", () => {
    expect(switchHref(member, from("?flik=installningar&del=moten"))).toBe(`/orgs/${B}`);
  });

  it("drops an unknown section but keeps Inställningar", () => {
    expect(switchHref(admin, from("?flik=installningar&del=nope"))).toBe(`/orgs/${B}?flik=installningar`);
  });

  it("keeps Översikt for everyone", () => {
    expect(switchHref(member, from("?flik=oversikt"))).toBe(`/orgs/${B}?flik=oversikt`);
  });

  it("keeps Kunder and Personer only where the modules are on", () => {
    expect(switchHref(company, from("?flik=kunder"))).toBe(`/orgs/${B}?flik=kunder`);
    expect(switchHref(company, from("?flik=personer"))).toBe(`/orgs/${B}?flik=personer`);
    expect(switchHref(admin, from("?flik=kunder"))).toBe(`/orgs/${B}`);
    // Not orgTab's admin mapping (Personer → Inställningar): the target has no Personer tab.
    expect(switchHref(admin, from("?flik=personer"))).toBe(`/orgs/${B}`);
  });

  it("drops every other parameter", () => {
    expect(switchHref(admin, from("?flik=oversikt&fel=namn&klart=x&kalender=ok&valkommen=1"))).toBe(`/orgs/${B}?flik=oversikt`);
    expect(switchHref(admin, from("?klart=x"))).toBe(`/orgs/${B}`);
  });

  it("del without Inställningar is dropped", () => {
    expect(switchHref(admin, from("?flik=oversikt&del=moten"))).toBe(`/orgs/${B}?flik=oversikt`);
  });

  it("sub-pages and pages outside an org open the default tab", () => {
    expect(switchHref(admin, from("?flik=installningar", `/orgs/${A}/mote/${A}`))).toBe(`/orgs/${B}`);
    expect(switchHref(admin, from("?flik=installningar", "/hem"))).toBe(`/orgs/${B}`);
    expect(switchHref(admin, from("", "/orgs"))).toBe(`/orgs/${B}`);
  });
});

describe("switcherTabs", () => {
  it("follows modules and role", () => {
    expect(switcherTabs({ customers: false, tree: false, isAdmin: false })).toEqual(["moten", "oversikt"]);
    expect(switcherTabs({ customers: true, tree: true, isAdmin: true })).toEqual(["moten", "oversikt", "kunder", "personer", "installningar"]);
  });
});

describe("currentOrgId", () => {
  it("finds the org of any of its pages", () => {
    expect(currentOrgId(`/orgs/${A}`)).toBe(A);
    expect(currentOrgId(`/orgs/${A}/mote/x`)).toBe(A);
    expect(currentOrgId("/orgs")).toBeNull();
    expect(currentOrgId("/hem")).toBeNull();
  });
});
