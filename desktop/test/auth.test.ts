import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AFTER_CODE_MS, codeFromDeepLink, deepLinkInArgv, newPkce, PENDING_TTL_MS, PendingSignIn, redeemRequest, redeemSucceeded, signInPageUrl } from "../src/auth";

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

  it("a stray or failed code doesn't spend the verifier; it stays until done() or 120 s after the first code", () => {
    let now = 0;
    const p = new PendingSignIn(() => now);
    const { verifier } = p.start();
    expect(p.forCode()).toBe(verifier); // a stray link
    now += AFTER_CODE_MS - 1;
    expect(p.forCode()).toBe(verifier); // the real one, still in time
    now += 2;
    expect(p.forCode()).toBeNull(); // 120 s after the first code
    p.start();
    expect(p.forCode()).not.toBeNull();
    p.done();
    expect(p.forCode()).toBeNull();
  });

  it("the verifier waits at most PENDING_TTL_MS for a first code", () => {
    let now = 0;
    const p = new PendingSignIn(() => now);
    p.start();
    now = PENDING_TTL_MS + 1;
    expect(p.forCode()).toBeNull();
  });

  it("a new sign-in replaces the waiting one", () => {
    const p = new PendingSignIn();
    p.start();
    const second = p.start();
    expect(p.forCode()).toBe(second.verifier);
  });

  it("knows a successful redeem by where it lands", () => {
    expect(redeemSucceeded(`${O}/hem`, O)).toBe(true);
    expect(redeemSucceeded(`${O}/hem?fel=app`, O)).toBe(false);
    expect(redeemSucceeded(`${O}/login?fel=app`, O)).toBe(false);
    expect(redeemSucceeded("https://evil.test/hem", O)).toBe(false);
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
