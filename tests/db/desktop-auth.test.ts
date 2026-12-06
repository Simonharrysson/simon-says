import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { mintDesktopCode, redeemDesktopCode } from "@/lib/desktop/auth";
import { adminClient, anonClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// 0103: the Mac app's one-time sign-in codes on the real stack: service role only, hashed,
// single use, ≤120 s, bound to user and challenge; and the public `desktop` update bucket.

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

describe.skipIf(!hasLocalSupabase)("desktop_auth_codes (0103)", () => {
  let user: TestUser;

  beforeAll(async () => {
    user = await createTestUser("desktop");
  });

  it("signed-in users and anon can neither read nor write the codes", async () => {
    const { challenge } = pkce();
    await mintDesktopCode(adminClient(), user.id, challenge);
    for (const db of [user.db, anonClient()]) {
      const { data, error } = await db.from("desktop_auth_codes").select("*");
      expect(error?.message ?? "", JSON.stringify(data)).toMatch(/permission denied/i);
      const { error: insertError } = await db
        .from("desktop_auth_codes")
        .insert({ code_hash: "a".repeat(64), user_id: user.id, code_challenge: challenge, expires_at: new Date(Date.now() + 60_000).toISOString() });
      expect(insertError?.message ?? "").toMatch(/permission denied/i);
    }
    const { error: rpcError } = await user.db.rpc("desktop_auth_codes_sweep");
    expect(rpcError).not.toBeNull();
  });

  it("stores only the hash; redeems once with the right verifier", async () => {
    const admin = adminClient();
    const { verifier, challenge } = pkce();
    const code = await mintDesktopCode(admin, user.id, challenge);
    const { data } = await admin.from("desktop_auth_codes").select("code_hash").eq("user_id", user.id);
    expect(JSON.stringify(data)).not.toContain(code);
    expect(await redeemDesktopCode(admin, code, verifier)).toEqual({ ok: true, userId: user.id });
    expect(await redeemDesktopCode(admin, code, verifier)).toEqual({ ok: false, reason: "unknown" });
  });

  it("a wrong verifier burns the code", async () => {
    const admin = adminClient();
    const { verifier, challenge } = pkce();
    const code = await mintDesktopCode(admin, user.id, challenge);
    expect(await redeemDesktopCode(admin, code, pkce().verifier)).toEqual({ ok: false, reason: "verifier" });
    expect(await redeemDesktopCode(admin, code, verifier)).toEqual({ ok: false, reason: "unknown" });
  });

  it("expired codes are refused, and the table refuses a lifetime over 120 s", async () => {
    const admin = adminClient();
    const { verifier, challenge } = pkce();
    const code = await mintDesktopCode(admin, user.id, challenge, new Date(Date.now() - 121_000));
    expect(await redeemDesktopCode(admin, code, verifier)).toEqual({ ok: false, reason: "expired" });
    const now = Date.now();
    const { error } = await admin.from("desktop_auth_codes").insert({
      code_hash: "b".repeat(64),
      user_id: user.id,
      code_challenge: challenge,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + 121_000).toISOString(),
    });
    expect(error).not.toBeNull();
  });

  it("the redeem's session step: an admin magic link verified by its token hash signs in that user", async () => {
    const { data, error } = await adminClient().auth.admin.generateLink({ type: "magiclink", email: user.email });
    expect(error).toBeNull();
    const tokenHash = data.properties?.hashed_token;
    expect(tokenHash).toBeTruthy();
    const db = anonClient();
    const { data: verified, error: verifyError } = await db.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash! });
    expect(verifyError).toBeNull();
    expect(verified.session?.access_token).toBeTruthy();
    expect(verified.user?.id).toBe(user.id);
    // Single use like the code itself.
    const { error: again } = await anonClient().auth.verifyOtp({ type: "magiclink", token_hash: tokenHash! });
    expect(again).not.toBeNull();
  });

  it("the `desktop` bucket is public to read and closed to signed-in writes", async () => {
    const { data } = await adminClient().storage.getBucket("desktop");
    expect(data?.public).toBe(true);
    const { error } = await user.db.storage.from("desktop").upload(`latest-mac-${randomBytes(4).toString("hex")}.yml`, "version: 9.9.9", { contentType: "text/yaml" });
    expect(error).not.toBeNull();
  });
});
