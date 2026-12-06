import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Mac app's "open in the browser" handoff (lib/desktop/app-bridge.ts): /appen/webblasare goes
// to a safe same-site page; /appen/drive starts the Drive consent in the browser.

const m = vi.hoisted(() => ({ user: { id: "u1" } as { id: string } | null, startDriveConsent: vi.fn() }));

vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  getEnv: () => ({ APP_URL: "https://simonsays.test" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: m.user } }) } }),
}));
vi.mock("@/app/(app)/drive-consent-actions", () => ({ startDriveConsent: m.startDriveConsent }));

const { GET: handoff } = await import("@/app/appen/webblasare/route");
const { GET: drive } = await import("@/app/appen/drive/route");
const O = "https://simonsays.test";

describe("browser handoff", () => {
  beforeEach(() => {
    m.user = { id: "u1" };
    m.startDriveConsent.mockReset().mockResolvedValue({ url: "https://accounts.google.test/consent" });
  });

  it("/appen/webblasare goes to the page, never off-site", () => {
    expect(handoff(new NextRequest(`${O}/appen/webblasare?till=${encodeURIComponent("/installningar")}`)).headers.get("location")).toBe(`${O}/installningar`);
    expect(handoff(new NextRequest(`${O}/appen/webblasare?till=${encodeURIComponent("//evil.test")}`)).headers.get("location")).toBe(`${O}/`);
    expect(handoff(new NextRequest(`${O}/appen/webblasare?till=${encodeURIComponent("https://evil.test")}`)).headers.get("location")).toBe(`${O}/`);
  });

  it("/appen/drive starts Google's Drive consent for the signed-in person, back to the page", async () => {
    const res = await drive(new NextRequest(`${O}/appen/drive?tillbaka=${encodeURIComponent("/orgs/x/protokoll")}`));
    expect(res.headers.get("location")).toBe("https://accounts.google.test/consent");
    expect(m.startDriveConsent).toHaveBeenCalledWith("/orgs/x/protokoll");
  });

  it("/appen/drive from another site (Sec-Fetch-Site cross-site) → Inställningar, no consent started", async () => {
    const res = await drive(new NextRequest(`${O}/appen/drive?tillbaka=%2Fhem`, { headers: { "sec-fetch-site": "cross-site" } }));
    expect(res.headers.get("location")).toBe(`${O}/installningar`);
    expect(m.startDriveConsent).not.toHaveBeenCalled();
    for (const site of ["none", "same-origin"]) {
      const ok = await drive(new NextRequest(`${O}/appen/drive?tillbaka=%2Fhem`, { headers: { "sec-fetch-site": site } }));
      expect(ok.headers.get("location"), site).toBe("https://accounts.google.test/consent");
    }
  });

  it("/appen/drive signed out → the sign-in first, back to the same consent", async () => {
    m.user = null;
    const res = await drive(new NextRequest(`${O}/appen/drive?tillbaka=${encodeURIComponent("/inloggad")}`));
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("next")).toBe(`/appen/drive?tillbaka=${encodeURIComponent("/inloggad")}`);
    expect(m.startDriveConsent).not.toHaveBeenCalled();
  });

  it("/appen/drive when Google can't start → back to the page", async () => {
    m.startDriveConsent.mockResolvedValue({ url: null });
    const res = await drive(new NextRequest(`${O}/appen/drive?tillbaka=${encodeURIComponent("/orgs/x")}`));
    expect(res.headers.get("location")).toBe(`${O}/orgs/x`);
  });
});
