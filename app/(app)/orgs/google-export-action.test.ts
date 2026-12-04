import { beforeEach, describe, expect, it, vi } from "vitest";
import { useTestEnv } from "@/test/env";

useTestEnv();

// setGoogleExportAction: never turned on where nothing is ever exported (groups on, the tree).

const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const m = vi.hoisted(() => ({
  org: { kind: "forening", groups_enabled: false } as Record<string, unknown> | null,
  updates: [] as unknown[],
  account: { googleSub: "sub-ekdala", lostAt: null } as { googleSub: string; lostAt: string | null } | null,
}));
vi.mock("@/lib/google/drive-account", () => ({ orgDriveAccount: async () => m.account }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (k: string) => k }));
vi.mock("@/lib/db/orgs", () => ({ myRole: async () => "admin", setSummarySettings: vi.fn(), updateOrgSettings: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.org, error: null }) }) }),
      update: (values: unknown) => ({
        eq: () => ({
          select: async () => {
            m.updates.push(values);
            return { data: [{ id: ORG }], error: null };
          },
        }),
      }),
    }),
  }),
}));

const { setGoogleExportAction } = await import("./settings-actions");

beforeEach(() => {
  m.org = { kind: "forening", groups_enabled: false };
  m.updates = [];
  m.account = { googleSub: "sub-ekdala", lostAt: null };
});

describe("setGoogleExportAction", () => {
  it("no Drive account, or a lost one: refused (the consent turns it on), nothing saved", async () => {
    m.account = null;
    expect(await setGoogleExportAction(ORG, true)).toEqual({ ok: false, message: "saveFailed" });
    m.account = { googleSub: "sub-ekdala", lostAt: "2026-12-01T00:00:00Z" };
    expect(await setGoogleExportAction(ORG, true)).toEqual({ ok: false, message: "saveFailed" });
    expect(m.updates).toEqual([]);
    expect(await setGoogleExportAction(ORG, false)).toEqual({ ok: true });
  });

  it("a förening without groups, with its Drive account: turned on", async () => {
    expect(await setGoogleExportAction(ORG, true)).toEqual({ ok: true });
    expect(m.updates).toEqual([{ google_export: true }]);
  });

  it("with groups (the tree): refused, nothing saved; turning off still works", async () => {
    m.org = { kind: "forening", groups_enabled: true };
    expect(await setGoogleExportAction(ORG, true)).toEqual({ ok: false, message: "saveFailed" });
    expect(m.updates).toEqual([]);
    expect(await setGoogleExportAction(ORG, false)).toEqual({ ok: true });
    expect(m.updates).toEqual([{ google_export: false }]);
  });
});
