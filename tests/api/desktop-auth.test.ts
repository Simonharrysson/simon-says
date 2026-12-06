import { createHash, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Mac app's sign-in (0103): POST /api/desktop/auth/code (mint, on the confirm page) and
// POST /api/desktop/auth/redeem (in the app's window). The code table is an in-memory stand-in
// with the same single-use DELETE … RETURNING semantics; Supabase Auth is mocked.

const ORIGIN = "https://simonsays.test";

const m = vi.hoisted(() => ({
  user: { id: "u1", email: "anna@forening.test" } as { id: string; email: string } | null,
  /** Who the redeem's getUser sees (the app's own cookie jar); null: signed out. */
  redeemUser: null as { id: string; email: string } | null,
  codes: new Map<string, { user_id: string; code_challenge: string; expires_at: string }>(),
  rate: new Map<string, number>(),
  rateLimit: Infinity,
  mode: "mint" as "mint" | "redeem",
  generateLink: vi.fn(),
  verifyOtp: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  getEnv: () => ({ APP_URL: "https://simonsays.test" }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: m.mode === "redeem" ? m.redeemUser : m.user } }),
      verifyOtp: m.verifyOtp,
      signOut: m.signOut,
    },
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    rpc: async (fn: string, args: { p_key: string; p_limit: number }) => {
      if (fn === "desktop_auth_codes_sweep") return { data: null, error: null };
      const hits = (m.rate.get(args.p_key) ?? 0) + 1;
      m.rate.set(args.p_key, hits);
      return { data: hits <= Math.min(args.p_limit, m.rateLimit), error: null };
    },
    from: (table: string) => {
      if (table !== "desktop_auth_codes") throw new Error(table);
      return {
        insert: async (row: { code_hash: string; user_id: string; code_challenge: string; expires_at: string }) => {
          m.codes.set(row.code_hash, { user_id: row.user_id, code_challenge: row.code_challenge, expires_at: row.expires_at });
          return { error: null };
        },
        delete: () => ({
          eq: (_col: string, hash: string) => ({
            select: async () => {
              const row = m.codes.get(hash);
              m.codes.delete(hash);
              return { data: row ? [row] : [], error: null };
            },
          }),
        }),
      };
    },
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: { id, email: "anna@forening.test" } }, error: null }),
        generateLink: m.generateLink,
      },
    },
  }),
}));

const { POST: mint } = await import("@/app/api/desktop/auth/code/route");
const { POST: redeem } = await import("@/app/api/desktop/auth/redeem/route");

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

const mintReq = (challenge: string, headers: Record<string, string> = { origin: ORIGIN, "sec-fetch-site": "same-origin" }) => {
  m.mode = "mint";
  return mint(new NextRequest(`${ORIGIN}/api/desktop/auth/code`, { method: "POST", body: JSON.stringify({ challenge }), headers: { "content-type": "application/json", ...headers } }));
};

const redeemReq = (code: string, verifier: string, headers: Record<string, string> = { "x-simon-says-app": "1", "sec-fetch-site": "none" }) => {
  m.mode = "redeem";
  return redeem(
    new NextRequest(`${ORIGIN}/api/desktop/auth/redeem`, {
      method: "POST",
      body: new URLSearchParams({ code, verifier }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    }),
  );
};

async function mintCode(challenge: string): Promise<string> {
  const res = await mintReq(challenge);
  expect(res.status).toBe(200);
  const { link } = (await res.json()) as { link: string };
  expect(link.startsWith("simonsays://auth?code=")).toBe(true);
  return new URL(link).searchParams.get("code")!;
}

describe("desktop sign-in", () => {
  beforeEach(() => {
    m.user = { id: "u1", email: "anna@forening.test" };
    m.codes.clear();
    m.rate.clear();
    m.rateLimit = Infinity;
    m.generateLink.mockReset().mockResolvedValue({ data: { properties: { hashed_token: "hashed-otp" } }, error: null });
    m.verifyOtp.mockReset().mockResolvedValue({ data: { session: { access_token: "x" }, user: { id: "u1" } }, error: null });
    m.signOut.mockReset().mockResolvedValue({ error: null });
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  describe("mint", () => {
    it("signed in, same origin → a simonsays:// link; only the code's hash is stored, bound to user and challenge, ≤120 s", async () => {
      const { challenge } = pkce();
      const before = Date.now();
      const code = await mintCode(challenge);
      expect(code).toMatch(/^ssd_[A-Za-z0-9_-]{43}$/);
      expect([...m.codes.keys()]).toEqual([createHash("sha256").update(code).digest("hex")]);
      const row = [...m.codes.values()][0];
      expect(row.user_id).toBe("u1");
      expect(row.code_challenge).toBe(challenge);
      expect(new Date(row.expires_at).getTime() - before).toBeLessThanOrEqual(120_000 + 1000);
    });

    it("signed out → 401, nothing minted", async () => {
      m.user = null;
      const res = await mintReq(pkce().challenge);
      expect(res.status).toBe(401);
      expect(m.codes.size).toBe(0);
    });

    it.each([
      ["another origin", { origin: "https://evil.test", "sec-fetch-site": "cross-site" }],
      ["no origin", {} as Record<string, string>],
      ["our origin but a cross-site fetch", { origin: ORIGIN, "sec-fetch-site": "cross-site" }],
      ["a same-site subdomain", { origin: ORIGIN, "sec-fetch-site": "same-site" }],
    ])("cross-site POST (%s) → 403, nothing minted", async (_what, headers) => {
      const res = await mintReq(pkce().challenge, headers);
      expect(res.status).toBe(403);
      expect(m.codes.size).toBe(0);
    });

    it("a malformed challenge → 400", async () => {
      const res = await mintReq("short");
      expect(res.status).toBe(400);
      expect(m.codes.size).toBe(0);
    });

    it("over the per-user limit → 429", async () => {
      for (let i = 0; i < 10; i++) expect((await mintReq(pkce().challenge)).status).toBe(200);
      expect((await mintReq(pkce().challenge)).status).toBe(429);
    });
  });

  describe("redeem", () => {
    beforeEach(() => {
      m.redeemUser = null; // the app's jar: not signed in yet
    });

    it("a refusal while the app is still signed in from before → Hem says so (/hem?fel=app)", async () => {
      m.redeemUser = { id: "u1", email: "anna@forening.test" };
      const { challenge } = pkce();
      const code = await mintCode(challenge);
      expect((await redeemReq(code, pkce().verifier)).headers.get("location")).toBe(`${ORIGIN}/hem?fel=app`);
    });

    it("the right verifier → a session via a server-side magic link, 303 to /hem; no token in the URL", async () => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      const res = await redeemReq(code, verifier);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/hem`);
      expect(m.generateLink).toHaveBeenCalledWith({ type: "magiclink", email: "anna@forening.test" });
      expect(m.verifyOtp).toHaveBeenCalledWith({ type: "magiclink", token_hash: "hashed-otp" });
      expect(m.codes.size).toBe(0);
    });

    it("a wrong verifier → refused, and the code is burnt (the right verifier fails after)", async () => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      const res = await redeemReq(code, pkce().verifier);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.verifyOtp).not.toHaveBeenCalled();
      expect((await redeemReq(code, verifier)).headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.verifyOtp).not.toHaveBeenCalled();
    });

    it("expired → refused", async () => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      for (const row of m.codes.values()) row.expires_at = new Date(Date.now() - 1000).toISOString();
      const res = await redeemReq(code, verifier);
      expect(res.headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.generateLink).not.toHaveBeenCalled();
    });

    it("reused → the second redeem is refused", async () => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      expect((await redeemReq(code, verifier)).headers.get("location")).toBe(`${ORIGIN}/hem`);
      expect((await redeemReq(code, verifier)).headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.verifyOtp).toHaveBeenCalledTimes(1);
    });

    it("an unknown or malformed code → refused", async () => {
      const { verifier } = pkce();
      expect((await redeemReq(`ssd_${randomBytes(32).toString("base64url")}`, verifier)).headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect((await redeemReq("nope", verifier)).headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.verifyOtp).not.toHaveBeenCalled();
    });

    it.each([
      ["a cross-site form (no app header)", { "sec-fetch-site": "cross-site" }],
      ["the app header from a cross-site page", { "x-simon-says-app": "1", "sec-fetch-site": "cross-site" }],
      ["the app header from a same-site page", { "x-simon-says-app": "1", "sec-fetch-site": "same-site" }],
      ["no app header at all", {} as Record<string, string>],
    ])("cross-site POST (%s) → 403, the code untouched", async (_what, headers) => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      const res = await redeemReq(code, verifier, headers);
      expect(res.status).toBe(403);
      expect(m.codes.size).toBe(1);
      expect(m.verifyOtp).not.toHaveBeenCalled();
    });

    it("a session for someone else than the code's user → signed out again, refused", async () => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      m.verifyOtp.mockResolvedValue({ data: { session: { access_token: "x" }, user: { id: "u2" } }, error: null });
      expect((await redeemReq(code, verifier)).headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.signOut).toHaveBeenCalled();
    });

    it("over the per-IP limit → refused before any lookup", async () => {
      const { verifier, challenge } = pkce();
      const code = await mintCode(challenge);
      m.rateLimit = 0;
      expect((await redeemReq(code, verifier)).headers.get("location")).toBe(`${ORIGIN}/login?fel=app`);
      expect(m.codes.size).toBe(1);
    });
  });
});
