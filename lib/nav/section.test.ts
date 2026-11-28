import { describe, expect, it } from "vitest";
import { navSection } from "./section";

const company = "5f0c1d2e-0000-4000-8000-000000000001";
const forening = "5f0c1d2e-0000-4000-8000-000000000002";

describe("navSection", () => {
  it("marks the plain sections", () => {
    expect(navSection("/hem")).toBe("/hem");
    expect(navSection("/privat/inspelning")).toBe("/privat");
    expect(navSection("/installningar")).toBe("/installningar");
    expect(navSection("/orgs")).toBe("/orgs");
  });

  it("every org's pages, a company's too, are Organisationer (0072); an old /foretag link as well", () => {
    expect(navSection(`/orgs/${company}`)).toBe("/orgs");
    expect(navSection(`/orgs/${company}/kund/abc`)).toBe("/orgs");
    expect(navSection(`/orgs/${forening}/protokoll`)).toBe("/orgs");
    expect(navSection("/foretag")).toBe("/orgs");
  });

  it("matches whole segments only", () => {
    expect(navSection("/hemma")).toBeUndefined();
    expect(navSection("/orgsx")).toBeUndefined();
    expect(navSection("/foretagx")).toBeUndefined();
    expect(navSection("/")).toBeUndefined();
  });
});
