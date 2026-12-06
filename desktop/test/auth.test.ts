import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { codeFromDeepLink, deepLinkInArgv, newPkce, PENDING_TTL_MS, PendingSignIn, redeemRequest, signInPageUrl } from "../src/auth";

const O = "https://simonsays.harrysson.co";
const code = `ssd_${"A".repeat(43)}`;

describe("app sign-in", () => {
  it("PKCE: a 43-char verifier and its S256 challenge; only the challenge goes in the browser URL", () => {
    const { verifier, challenge } = newPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    const url = signInPageUrl(O, challenge);
    expect(url).toBe(`${O}/appen/logga-in?c=${challenge}`);
    expect(url).not.toContain(verifier);
    expect(newPkce().verifier).not.toBe(verifier);
  });

  it("reads the code from simonsays://auth only", () => {
    expect(codeFromDeepLink(`simonsays://auth?code=${code}`)).toBe(code);
    expect(codeFromDeepLink(`simonsays://other?code=${code}`)).toBeNull();
    expect(codeFromDeepLink(`https://auth?code=${code}`)).toBeNull();
    expect(codeFromDeepLink("simonsays://auth?code=short")).toBeNull();
    expect(codeFromDeepLink("simonsays://auth")).toBeNull();
    expect(codeFromDeepLink("::")).toBeNull();
  });

  it("finds the deep link among a second instance's arguments", () => {
    expect(deepLinkInArgv(["/Applications/Simon Says.app", `simonsays://auth?code=${code}`])).toBe(`simonsays://auth?code=${code}`);
    expect(deepLinkInArgv(["/x", "--flag"])).toBeNull();
  });

  it("a verifier is spent once and expires", () => {
    let now = 0;
    const p = new PendingSignIn(() => now);
    const { verifier } = p.start();
    expect(p.take()).toBe(verifier);
    expect(p.take()).toBeNull();
    p.start();
    now = PENDING_TTL_MS + 1;
    expect(p.take()).toBeNull();
  });

  it("a new sign-in replaces the waiting one", () => {
    const p = new PendingSignIn();
    p.start();
    const second = p.start();
    expect(p.take()).toBe(second.verifier);
  });

  it("redeems with a form POST carrying the app header; nothing secret in the URL", () => {
    const r = redeemRequest(O, code, "v".repeat(43));
    expect(r.url).toBe(`${O}/api/desktop/auth/redeem`);
    expect(r.url).not.toContain(code);
    expect(new URLSearchParams(r.body).get("verifier")).toBe("v".repeat(43));
    expect(r.extraHeaders).toContain("X-Simon-Says-App: 1");
    expect(r.extraHeaders).toContain("Content-Type: application/x-www-form-urlencoded");
  });
});
