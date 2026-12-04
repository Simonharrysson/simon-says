import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTestEnv } from "@/test/env";

useTestEnv();

// GET /api/google/drive-account/callback (0070): Google's answer to "Använd ett annat
// Google-konto". Fictional förening and accounts.

const m = vi.hoisted(() => ({
  user: { id: "u-admin" } as { id: string } | null,
  role: "admin" as string | null,
  org: { id: "", kind: "forening", name: "Ekdala IF" } as { id: string; kind?: string; name?: string; groups_enabled?: boolean } | null,
  foretag: false,
  exchange: vi.fn(),
  store: vi.fn(),
  notify: vi.fn(),
  /** The admin's own client's update of orgs (the export switch): what it set, and its answer. */
  orgUpdates: [] as { values: Record<string, unknown>; id: string }[],
  orgUpdateError: null as { code: string } | null,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: m.user } }) },
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: (_col: string, id: string) => ({
          select: async () => {
            if (table !== "orgs") throw new Error(`unexpected table ${table}`);
            m.orgUpdates.push({ values, id });
            return m.orgUpdateError ? { data: null, error: m.orgUpdateError } : { data: [{ id }], error: null };
          },
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/db/orgs", () => ({
  getOrg: async () => m.org,
  myRole: async () => m.role,
  listPeople: async () => [{ member_user_id: "u-admin", name: "Anna Berg" }],
}));
vi.mock("@/lib/foretag/guard", () => ({ isForetagOrg: async () => m.foretag }));
vi.mock("@/lib/google/drive-account", () => ({ storeOrgDriveAccount: m.store }));
vi.mock("@/lib/google/drive-account-notify", () => ({ notifyDriveAccountReplaced: m.notify }));
vi.mock("@/lib/google/drive-account-oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/drive-account-oauth")>()),
  exchangeDriveAccountCode: m.exchange,
}));

const { GET } = await import("@/app/api/google/drive-account/callback/route");
const { startDriveAccountFlow, STATE_COOKIE } = await import("@/lib/google/drive-account-oauth");

const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ACCOUNT = { refreshToken: "rt", scope: "openid email https://www.googleapis.com/auth/drive.file", sub: "sub-ekdala", email: "styrelsen@ekdala.test" };

function answer(params: Record<string, string>, opts: { cookie?: string | null; intent?: "export"; from?: "kom-igang" | "installningar" } = {}) {
  const flow = startDriveAccountFlow({ userId: "u-admin", orgId: ORG, from: opts.from ?? "kom-igang", intent: opts.intent });
  const state = new URL(flow.url).searchParams.get("state")!;
  const url = new URL("https://example.com/api/google/drive-account/callback");
  for (const [k, v] of Object.entries({ state, ...params })) url.searchParams.set(k, v);
  const cookie = opts.cookie === undefined ? flow.cookie : opts.cookie;
  return GET(new NextRequest(url, { headers: cookie ? { cookie: `${STATE_COOKIE}=${cookie}` } : {} }));
}
const location = (res: Response) => res.headers.get("location");

beforeEach(() => {
  m.user = { id: "u-admin" };
  m.role = "admin";
  m.org = { id: ORG, kind: "forening", name: "Ekdala IF" };
  m.foretag = false;
  m.exchange.mockReset().mockResolvedValue({ ok: true, account: ACCOUNT });
  m.store.mockReset().mockResolvedValue({ replaced: null });
  m.notify.mockReset().mockResolvedValue(1);
  m.orgUpdates = [];
  m.orgUpdateError = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("GET /api/google/drive-account/callback", () => {
  it("the admin who started it: stores the account for the förening, back to the step, cookie cleared", async () => {
    const res = await answer({ code: "c1" });
    expect(location(res)).toBe(`https://example.com/orgs/${ORG}/kom-igang?steg=mapp&drivekonto=ok`);
    expect(m.store).toHaveBeenCalledWith({ orgId: ORG, connectedBy: "u-admin", googleSub: "sub-ekdala", googleEmail: "styrelsen@ekdala.test", refreshToken: "rt", scope: ACCOUNT.scope });
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${STATE_COOKIE}=;.*Max-Age=0`, "i"));
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("CSRF: no cookie, a forged state or another signed-in user stores nothing", async () => {
    expect(location(await answer({ code: "c1" }, { cookie: null }))).toBe("https://example.com/");
    expect(location(await answer({ code: "c1", state: "forged" }))).toBe("https://example.com/");
    m.user = { id: "u-someone-else" };
    expect(location(await answer({ code: "c1" }))).toBe("https://example.com/");
    m.user = null;
    expect(location(await answer({ code: "c1" }))).toBe("https://example.com/login");
    expect(m.exchange).not.toHaveBeenCalled();
    expect(m.store).not.toHaveBeenCalled();
  });

  it("no longer an admin (or a Företag / Privat space) by the time Google answers: nothing stored", async () => {
    m.role = "member";
    expect(location(await answer({ code: "c1" }))).toBe(`https://example.com/orgs/${ORG}`);
    m.role = "admin";
    m.foretag = true;
    await answer({ code: "c1" });
    m.foretag = false;
    m.org = { id: ORG, kind: "privat" };
    await answer({ code: "c1" });
    expect(m.exchange).not.toHaveBeenCalled();
    expect(m.store).not.toHaveBeenCalled();
  });

  it("cancelled at Google or Drive unticked: nej; a failure: fel; nothing stored", async () => {
    expect(location(await answer({ error: "access_denied" }))).toMatch(/drivekonto=nej$/);
    m.exchange.mockResolvedValue({ ok: false, reason: "no_drive" });
    expect(location(await answer({ code: "c1" }))).toMatch(/drivekonto=nej$/);
    m.exchange.mockResolvedValue({ ok: false, reason: "identity" });
    expect(location(await answer({ code: "c1" }))).toMatch(/drivekonto=fel$/);
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.exchange.mockRejectedValue(new Error("invalid_grant"));
    expect(location(await answer({ code: "c1" }))).toMatch(/drivekonto=fel$/);
    expect(m.store).not.toHaveBeenCalled();
  });

  it("replacing another admin's account tells the other admins; renewing your own tells no one", async () => {
    await answer({ code: "c1" });
    expect(m.notify).not.toHaveBeenCalled();
    m.store.mockResolvedValue({ replaced: { email: "gamla@ekdala.test", connectedBy: "u-other" } });
    expect(location(await answer({ code: "c1" }))).toMatch(/drivekonto=ok$/);
    expect(m.notify).toHaveBeenCalledWith({ orgId: ORG, orgName: "Ekdala IF", byUserId: "u-admin", byName: "Anna Berg", oldEmail: "gamla@ekdala.test", newEmail: "styrelsen@ekdala.test" });
  });
  describe("turning on Spara i Google Docs (intent export)", () => {
    const SETTINGS = `https://example.com/orgs/${ORG}?flik=installningar&del=moten`;

    it("granted: the account is stored, then the export is turned on with the admin's own client", async () => {
      const res = await answer({ code: "c1" }, { intent: "export", from: "installningar" });
      expect(location(res)).toBe(`${SETTINGS}&drivekonto=ok`);
      expect(m.store).toHaveBeenCalledTimes(1);
      expect(m.orgUpdates).toEqual([{ values: { google_export: true }, id: ORG }]);
    });

    it("cancelled at Google: nothing stored, the export stays off, back with drivekonto=nej", async () => {
      const res = await answer({ error: "access_denied" }, { intent: "export", from: "installningar" });
      expect(location(res)).toBe(`${SETTINGS}&drivekonto=nej`);
      expect(m.store).not.toHaveBeenCalled();
      expect(m.orgUpdates).toEqual([]);
    });

    it("Drive unticked: nothing stored, the export stays off (nej)", async () => {
      m.exchange.mockResolvedValue({ ok: false, reason: "no_drive" });
      expect(location(await answer({ code: "c1" }, { intent: "export", from: "installningar" }))).toBe(`${SETTINGS}&drivekonto=nej`);
      expect(m.orgUpdates).toEqual([]);
    });

    it("the setting can't be saved (no longer allowed): fel, said so", async () => {
      m.orgUpdateError = { code: "42501" };
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect(location(await answer({ code: "c1" }, { intent: "export", from: "installningar" }))).toBe(`${SETTINGS}&drivekonto=fel`);
    });

    it("a förening with groups (nothing is ever exported there): the account is stored, the export stays off", async () => {
      m.org = { id: ORG, kind: "forening", name: "Ekdala IF", groups_enabled: true };
      expect(location(await answer({ code: "c1" }, { intent: "export", from: "installningar" }))).toBe(`${SETTINGS}&drivekonto=ok`);
      expect(m.orgUpdates).toEqual([]);
    });

    it("no intent (connect or switch the account): the export setting is never touched", async () => {
      await answer({ code: "c1" }, { from: "installningar" });
      expect(m.store).toHaveBeenCalledTimes(1);
      expect(m.orgUpdates).toEqual([]);
    });

    it("another signed-in user, or no longer an admin: nothing stored, the export stays off", async () => {
      m.user = { id: "u-someone-else" };
      await answer({ code: "c1" }, { intent: "export" });
      m.user = { id: "u-admin" };
      m.role = "member";
      await answer({ code: "c1" }, { intent: "export" });
      expect(m.store).not.toHaveBeenCalled();
      expect(m.orgUpdates).toEqual([]);
    });
  });
});
