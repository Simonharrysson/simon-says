import { describe, expect, it } from "vitest";
import { hashShareToken, isShareToken, newShareToken, sharePath } from "./token";

describe("share link token (0094)", () => {
  it("is 256 bits of base64url (43 characters), different every time", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newShareToken()));
    expect(seen.size).toBe(200);
    for (const t of seen) {
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(t, "base64url")).toHaveLength(32);
      expect(isShareToken(t)).toBe(true);
    }
  });

  it("refuses anything else before a lookup", () => {
    for (const bad of [null, undefined, 42, "", "abc", `${newShareToken()}x`, newShareToken().slice(1), "a".repeat(42) + "=", "../" + "a".repeat(40), "a".repeat(42) + "/"]) {
      expect(isShareToken(bad)).toBe(false);
    }
  });

  it("is stored as its sha256 (hex), never as itself", () => {
    const t = newShareToken();
    const h = hashShareToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(t);
    expect(hashShareToken(t)).toBe(h);
    expect(hashShareToken(newShareToken())).not.toBe(h);
  });

  it("the public path", () => {
    expect(sharePath("tok")).toBe("/p/tok");
  });
});
