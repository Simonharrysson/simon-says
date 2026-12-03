import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openToken, sealToken } from "./seal";
import { newShareToken } from "./token";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("share token seal (0094)", () => {
  const key = randomBytes(32);
  it("opens for its own meeting and key", () => {
    const t = newShareToken();
    const blob = sealToken(t, A, key);
    expect(blob).toMatch(/^v1:/);
    expect(blob).not.toContain(t);
    expect(openToken(blob, A, key)).toBe(t);
  });
  it("never for another meeting, another key or a damaged blob", () => {
    const blob = sealToken(newShareToken(), A, key);
    expect(openToken(blob, B, key)).toBeNull();
    expect(openToken(blob, A, randomBytes(32))).toBeNull();
    expect(openToken(blob.slice(0, -4) + "AAAA", A, key)).toBeNull();
    expect(openToken("v2:xyz", A, key)).toBeNull();
  });
});
