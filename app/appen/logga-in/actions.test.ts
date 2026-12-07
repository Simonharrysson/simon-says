import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ signOut: vi.fn(async () => ({ error: null })) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({
    auth: { signOut: m.signOut, getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

const { switchAccountHere } = await import("./actions");
const form = (next: string) => {
  const f = new FormData();
  f.set("next", next);
  return f;
};

describe("Byt konto on /appen/logga-in", () => {
  it("signs out this browser only, never the app or other devices, and returns to the confirm page", async () => {
    await expect(switchAccountHere(form("/appen/logga-in?c=abc"))).rejects.toThrow("REDIRECT /appen/logga-in?c=abc");
    expect(m.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("never redirects off-site", async () => {
    await expect(switchAccountHere(form("//evil.test"))).rejects.toThrow("REDIRECT /");
  });
});
