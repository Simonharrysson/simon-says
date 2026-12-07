import { describe, expect, it } from "vitest";
import { siteOrigin, testHarness } from "../src/config";
import { browserHandoff, isExternalSafe, isGoogleSignInStart, isHome, isOurs, mayCheck, mayGrant, newMeetingPath } from "../src/nav";

const O = "https://simonsays.harrysson.co";
const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("siteOrigin", () => {
  it("defaults to prod; SIMON_SAYS_URL overrides; only https or localhost http", () => {
    expect(siteOrigin({})).toBe(O);
    expect(siteOrigin({ SIMON_SAYS_URL: "http://localhost:3000/hem" })).toBe("http://localhost:3000");
    expect(() => siteOrigin({ SIMON_SAYS_URL: "http://evil.test" })).toThrow();
    expect(() => siteOrigin({ SIMON_SAYS_URL: "file:///etc/passwd" })).toThrow();
  });
});

describe("testHarness", () => {
  it("only unpackaged, only with SIMON_SAYS_E2E=1 and an absolute data folder", () => {
    expect(testHarness(false, {})).toBeNull();
    expect(testHarness(true, { SIMON_SAYS_E2E: "1", SIMON_SAYS_USER_DATA: "/tmp/x" })).toBeNull();
    expect(testHarness(false, { SIMON_SAYS_E2E: "1", SIMON_SAYS_USER_DATA: "/tmp/x" })).toEqual({ userData: "/tmp/x" });
    expect(() => testHarness(false, { SIMON_SAYS_E2E: "1" })).toThrow();
    expect(() => testHarness(false, { SIMON_SAYS_E2E: "1", SIMON_SAYS_USER_DATA: "relative" })).toThrow();
  });
});

describe("navigation allow-list", () => {
  it("only our exact origin", () => {
    expect(isOurs(`${O}/hem`, O)).toBe(true);
    for (const u of ["https://simonsays.harrysson.co.evil.test/", "http://simonsays.harrysson.co/hem", "https://evil.test/?x=https://simonsays.harrysson.co", "https://user@evil.test", "javascript:alert(1)", "not a url"]) {
      expect(isOurs(u, O), u).toBe(false);
    }
  });

  it("external: http and https only", () => {
    expect(isExternalSafe("https://docs.google.com/x")).toBe(true);
    expect(isExternalSafe("mailto:simon@harrysson.co")).toBe(false);
    for (const u of ["file:///Applications", "javascript:alert(1)", "simonsays://auth?code=x", "smb://host/share", "x"]) expect(isExternalSafe(u), u).toBe(false);
  });

  it("recognises the start of Google sign-in", () => {
    expect(isGoogleSignInStart("https://orvdeynkpfcujocrjgud.supabase.co/auth/v1/authorize?provider=google")).toBe(true);
    expect(isGoogleSignInStart("https://accounts.google.com/o/oauth2/v2/auth?x=1")).toBe(true);
    expect(isGoogleSignInStart("https://orvdeynkpfcujocrjgud.supabase.co/storage/v1/object/public/desktop/x")).toBe(false);
    expect(isGoogleSignInStart("https://docs.google.com/document/d/1")).toBe(false);
    expect(isGoogleSignInStart("https://evil.test/auth/v1/authorize")).toBe(false);
    const consent = `https://orvdeynkpfcujocrjgud.supabase.co/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent("https://simonsays.harrysson.co/auth/callback?next=/hem&atkomst=kalender")}`;
    expect(isGoogleSignInStart(consent)).toBe(false);
  });
});

describe("⌘N and ⌘K", () => {
  it("a new meeting in the förening on screen, else Privat", () => {
    expect(newMeetingPath(`${O}/orgs/${ORG}/protokoll`, O)).toBe(`/meetings/ny/${ORG}`);
    expect(newMeetingPath(`${O}/orgs/${ORG}`, O)).toBe(`/meetings/ny/${ORG}`);
    expect(newMeetingPath(`${O}/hem`, O)).toBe("/meetings/ny");
    expect(newMeetingPath(`${O}/orgs/not-a-uuid`, O)).toBe("/meetings/ny");
    expect(newMeetingPath(`https://evil.test/orgs/${ORG}`, O)).toBe("/meetings/ny");
    expect(newMeetingPath(null, O)).toBe("/meetings/ny");
  });

  it("knows when Hem is on screen", () => {
    expect(isHome(`${O}/hem`, O)).toBe(true);
    expect(isHome(`${O}/hem?x=1`, O)).toBe(true);
    expect(isHome(`${O}/hemma`, O)).toBe(false);
    expect(isHome(`https://evil.test/hem`, O)).toBe(false);
  });
});

describe("Google consent goes to the browser (the app branch of Koppla kalender / Drive)", () => {
  it("our handoff link opens the page in the browser", () => {
    expect(browserHandoff(`${O}/appen/webblasare?till=${encodeURIComponent("/installningar")}`, O)).toBe(`${O}/installningar`);
    expect(browserHandoff(`${O}/appen/webblasare?till=${encodeURIComponent("/appen/drive?tillbaka=%2Forgs%2Fx")}`, O)).toBe(`${O}/appen/drive?tillbaka=%2Forgs%2Fx`);
  });

  it("never leaves our origin", () => {
    for (const till of ["//evil.test/x", "https://evil.test", "/\\evil.test", "javascript:alert(1)"]) {
      expect(browserHandoff(`${O}/appen/webblasare?till=${encodeURIComponent(till)}`, O), till).toBe(`${O}/`);
    }
    expect(browserHandoff(`https://evil.test/appen/webblasare?till=%2Fhem`, O)).toBeNull();
    expect(browserHandoff(`${O}/hem`, O)).toBeNull();
  });

  it("a consent that slipped through opens its return page in the browser, never Google in the app", () => {
    const consent = `https://orvdeynkpfcujocrjgud.supabase.co/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(`${O}/auth/callback?next=/installningar&atkomst=kalender`)}`;
    expect(browserHandoff(consent, O)).toBe(`${O}/installningar`);
    const signIn = `https://orvdeynkpfcujocrjgud.supabase.co/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(`${O}/auth/callback`)}`;
    expect(browserHandoff(signIn, O)).toBeNull();
    const foreign = `https://orvdeynkpfcujocrjgud.supabase.co/auth/v1/authorize?redirect_to=${encodeURIComponent("https://evil.test/auth/callback?atkomst=x&next=/hem")}`;
    expect(browserHandoff(foreign, O)).toBeNull();
  });
});

describe("permissions", () => {
  it("the microphone only: audio yes, video or both no", () => {
    expect(mayGrant("media", O, `${O}/meetings/ny/x`, ["audio"])).toBe(true);
    expect(mayGrant("media", O, `${O}/meetings/ny/x`, ["video"])).toBe(false);
    expect(mayGrant("media", O, `${O}/meetings/ny/x`, ["audio", "video"])).toBe(false);
    expect(mayGrant("media", O, `${O}/meetings/ny/x`, [])).toBe(false);
    expect(mayGrant("media", O, `${O}/meetings/ny/x`)).toBe(false);
  });

  it("only our origin, only the listed permissions", () => {
    expect(mayGrant("media", O, "https://evil.test/", ["audio"])).toBe(false);
    expect(mayGrant("clipboard-sanitized-write", O, `${O}/hem`)).toBe(true);
    for (const p of ["geolocation", "midi", "openExternal", "hid"]) expect(mayGrant(p, O, `${O}/hem`), p).toBe(false);
  });

  // Deliberate (2026-12-06): the web recorder shares the call's tab sound with getDisplayMedia until
  // phase 2's native capture, so the app allows the screen share for our origin (the person still
  // picks in the macOS picker).
  it("the screen/tab share, for our origin only", () => {
    expect(mayGrant("display-capture", O, `${O}/meetings/ny/x`)).toBe(true);
    expect(mayGrant("display-capture", O, "https://evil.test/")).toBe(false);
  });

  it("permission checks: media with no or unknown type (device labels) and audio yes; the camera no", () => {
    expect(mayCheck("media", O, O)).toBe(true);
    expect(mayCheck("media", O, O, "unknown")).toBe(true);
    expect(mayCheck("media", O, O, "audio")).toBe(true);
    expect(mayCheck("media", O, O, "video")).toBe(false);
    expect(mayCheck("media", O, "https://evil.test", "audio")).toBe(false);
    expect(mayCheck("display-capture", O, O)).toBe(true);
    expect(mayCheck("geolocation", O, O)).toBe(false);
  });
});
