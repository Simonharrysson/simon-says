import { describe, expect, it } from "vitest";
import { isClientRoute, mayPrefetchData } from "./links";

describe("isClientRoute", () => {
  it("app pages navigate client-side", () => {
    for (const href of ["/hem", "/orgs", "/orgs/abc?flik=oversikt", "/privat/mote/x", "/installningar", "/status", "/integritet#mejl", "/"]) {
      expect(isClientRoute(href), href).toBe(true);
    }
  });
  it("route handlers, sign-in, the live page and outside links load in full", () => {
    for (const href of ["/api/health", "/auth/callback", "/sprak?till=en", "/login", "/login?next=/hem", "/meetings/ny/abc", "/appen/webblasare?till=%2Fhem", "/meetings/abc", "/join/xyz", "/mejl?t=1", "https://docs.google.com/x", "//evil.test", "#bjud-in", "", null, undefined]) {
      expect(isClientRoute(href), String(href)).toBe(false);
    }
  });
  it("only whole path segments count", () => {
    expect(isClientRoute("/meetingsarkiv")).toBe(true);
    expect(isClientRoute("/apis")).toBe(true);
  });
});

describe("mayPrefetchData", () => {
  const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  it("the rail's sections and an org's page render ahead with data", () => {
    for (const href of ["/hem", "/installningar", "/orgs", `/orgs/${ORG}`, `/orgs/${ORG}?flik=installningar`]) expect(mayPrefetchData(href), href).toBe(true);
  });
  it("everything else warms its loading state only: /privat (creates the space), deeper pages, full loads", () => {
    for (const href of ["/privat", "/privat?fel=x", "/privat/ctx", `/orgs/${ORG}/protokoll`, `/orgs/${ORG}/mote/x`, "/meetings/abc", "/api/health", "/login", "/hem#x", null]) {
      expect(mayPrefetchData(href), String(href)).toBe(false);
    }
  });
});
