import { describe, expect, it } from "vitest";
import { browserHandoffHref, driveConsentHandoffHref, inDesktopApp } from "./app-bridge";

describe("the Mac app bridge", () => {
  it("knows the app by window.simonSays.isApp only", () => {
    expect(inDesktopApp({ simonSays: { isApp: true } })).toBe(true);
    expect(inDesktopApp({ simonSays: { isApp: "yes" } })).toBe(false);
    expect(inDesktopApp({})).toBe(false);
    expect(inDesktopApp(undefined)).toBe(false);
  });

  it("hands a same-site page to the browser; anything else becomes /", () => {
    expect(browserHandoffHref("/installningar")).toBe("/appen/webblasare?till=%2Finstallningar");
    expect(browserHandoffHref("/orgs/x/kom-igang?steg=2")).toBe(`/appen/webblasare?till=${encodeURIComponent("/orgs/x/kom-igang?steg=2")}`);
    expect(browserHandoffHref("//evil.test")).toBe("/appen/webblasare?till=%2F");
    expect(browserHandoffHref("https://evil.test/")).toBe("/appen/webblasare?till=%2F");
  });

  it("the Drive consent goes to the browser through /appen/drive, back to the same page", () => {
    const href = driveConsentHandoffHref("/orgs/x/protokoll?a=1");
    const till = new URLSearchParams(href.split("?").slice(1).join("?")).get("till")!;
    expect(href.startsWith("/appen/webblasare?till=")).toBe(true);
    expect(till).toBe(`/appen/drive?tillbaka=${encodeURIComponent("/orgs/x/protokoll?a=1")}`);
    expect(new URLSearchParams(till.split("?")[1]).get("tillbaka")).toBe("/orgs/x/protokoll?a=1");
  });
});
