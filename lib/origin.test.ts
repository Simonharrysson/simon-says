import { describe, expect, it } from "vitest";
import { appOrigin, crossSite } from "./origin";

describe("appOrigin", () => {
  it("is APP_URL's origin, without a path or trailing slash", () => {
    expect(appOrigin("https://simonsays.harrysson.co/")).toBe("https://simonsays.harrysson.co");
    expect(appOrigin("https://simonsays.harrysson.co/x/y")).toBe("https://simonsays.harrysson.co");
  });
  it("keeps localhost working in dev", () => {
    expect(appOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });
});

describe("crossSite (voice uploads accept same-origin requests only)", () => {
  const app = "https://simonsays.test";
  const h = (o: Record<string, string>) => new Headers(o);
  it("lets a same-origin request through, and one with neither header (a non-browser client)", () => {
    expect(crossSite(h({ "sec-fetch-site": "same-origin", origin: app }), app)).toBe(false);
    expect(crossSite(h({}), app)).toBe(false);
    expect(crossSite(h({ origin: app }), app)).toBe(false);
  });
  it("refuses another site, a sibling subdomain, or a foreign Origin", () => {
    expect(crossSite(h({ "sec-fetch-site": "cross-site" }), app)).toBe(true);
    expect(crossSite(h({ "sec-fetch-site": "same-site" }), app)).toBe(true);
    expect(crossSite(h({ "sec-fetch-site": "none" }), app)).toBe(true);
    expect(crossSite(h({ origin: "https://evil.test" }), app)).toBe(true);
    expect(crossSite(h({ origin: "null" }), app)).toBe(true);
    expect(crossSite(h({ "sec-fetch-site": "same-origin", origin: "https://evil.test" }), app)).toBe(true);
  });
});
