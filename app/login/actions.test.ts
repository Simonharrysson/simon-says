import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTestEnv } from "@/test/env";

useTestEnv();

// "Logga in med Google": what the sign-in asks Google for (identity only since 2026-12-04).

const m = vi.hoisted(() => ({ oauth: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { signInWithOAuth: m.oauth } }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const { signInWithGoogle } = await import("./actions");

beforeEach(() => {
  m.oauth.mockReset().mockResolvedValue({ data: { url: "https://supabase.example/authorize" }, error: null });
});

describe("signInWithGoogle", () => {
  it("asks for openid email profile only: no Drive, no offline access, no forced consent", async () => {
    await expect(signInWithGoogle()).rejects.toThrow("REDIRECT https://supabase.example/authorize");
    const { provider, options } = m.oauth.mock.calls[0][0];
    expect(provider).toBe("google");
    expect(options.scopes).toBe("openid email profile");
    expect(options.scopes).not.toMatch(/drive|calendar/);
    expect(options.queryParams).toEqual({ prompt: "select_account" });
    expect(options.queryParams).not.toHaveProperty("access_type");
    expect(options.queryParams).not.toHaveProperty("include_granted_scopes");
    expect(options.redirectTo).toBe("https://example.com/auth/callback");
  });

  it("keeps a safe invite path, drops an unsafe one", async () => {
    const form = (next: string) => {
      const f = new FormData();
      f.set("next", next);
      return f;
    };
    await expect(signInWithGoogle(form("/join/Abc-1_x"))).rejects.toThrow("REDIRECT");
    expect(m.oauth.mock.calls[0][0].options.redirectTo).toBe("https://example.com/auth/callback?next=%2Fjoin%2FAbc-1_x");
    await expect(signInWithGoogle(form("//evil.com"))).rejects.toThrow("REDIRECT");
    expect(m.oauth.mock.calls[1][0].options.redirectTo).toBe("https://example.com/auth/callback");
  });
});
