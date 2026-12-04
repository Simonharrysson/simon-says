import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTestEnv } from "@/test/env";

useTestEnv();

// The person's own Drive (drive.file), asked when the Picker finds no grant: what it asks Google
// for, and where it may return to.

const m = vi.hoisted(() => ({ oauth: vi.fn(), user: { id: "u1", email: "anna@ekdala.test" } as { id: string; email?: string } | null }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: m.user } }), signInWithOAuth: m.oauth } }),
}));

const { startDriveConsent } = await import("./drive-consent-actions");
const ORG = "/orgs/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  m.user = { id: "u1", email: "anna@ekdala.test" };
  m.oauth.mockReset().mockResolvedValue({ data: { url: "https://supabase.example/authorize" }, error: null });
});

const next = () => new URL(m.oauth.mock.calls.at(-1)![0].options.redirectTo).searchParams;

describe("startDriveConsent", () => {
  it("drive.file + identity only, offline + consent for a refresh token, the user's own address, never merged with earlier grants", async () => {
    expect(await startDriveConsent(`${ORG}?flik=installningar`)).toEqual({ url: "https://supabase.example/authorize" });
    const { provider, options } = m.oauth.mock.calls[0][0];
    expect(provider).toBe("google");
    expect(options.scopes).toBe("openid email profile https://www.googleapis.com/auth/drive.file");
    expect(options.queryParams).toEqual({ access_type: "offline", prompt: "consent", login_hint: "anna@ekdala.test" });
    expect(next().get("atkomst")).toBe("drivefil");
    expect(next().get("next")).toBe(`${ORG}?flik=installningar`);
  });

  it("no open redirect: an unsafe page becomes /orgs; an earlier answer is dropped", async () => {
    for (const bad of ["//evil.com", "https://evil.com/x", "/\\evil.com", "/a?b=\\evil"]) {
      await startDriveConsent(bad);
      expect(next().get("next")).toBe("/orgs");
      expect(new URL(m.oauth.mock.calls.at(-1)![0].options.redirectTo).origin).toBe("https://example.com");
    }
    await startDriveConsent(`${ORG}?flik=oversikt&drivefil=nej`);
    expect(next().get("next")).toBe(`${ORG}?flik=oversikt`);
  });

  it("signed out, or Supabase can't start: no URL", async () => {
    m.user = null;
    expect(await startDriveConsent(ORG)).toEqual({ url: null });
    expect(m.oauth).not.toHaveBeenCalled();
    m.user = { id: "u1" };
    m.oauth.mockResolvedValue({ data: { url: null }, error: { message: "down" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await startDriveConsent(ORG)).toEqual({ url: null });
  });
});
