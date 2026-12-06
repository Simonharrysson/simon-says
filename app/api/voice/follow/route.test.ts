import { beforeEach, describe, expect, it, vi } from "vitest";

// The token for following a reader (Konto → Din röst): everything around the route is mocked;
// nothing leaves.

const m = vi.hoisted(() => ({
  user: { id: "11111111-1111-4111-8111-111111111111" } as { id: string } | null,
  rate: vi.fn(),
  reserve: vi.fn(),
  mint: vi.fn(),
  dev: null as string | null,
  env: { KILL_SWITCH: false, ELEVENLABS_USD_PER_HOUR: 0.36 },
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: m.user } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ rpc: m.rate }) }));
vi.mock("@/lib/voice/spend", () => ({ reserveVoiceSpend: m.reserve }));
vi.mock("@/lib/env", () => ({ getEnv: () => m.env }));
vi.mock("@/lib/origin", () => ({ crossSite: (h: Headers) => h.get("sec-fetch-site") === "cross-site" }));
vi.mock("@/lib/elevenlabs/token", () => ({
  mintToken: m.mint,
  devWsOverride: () => m.dev,
  followWsUrl: (lang: string) => `wss://el.test/realtime?model_id=scribe_v3_live&language_code=${lang}`,
}));

const { POST } = await import("./route");
const { NextRequest } = await import("next/server");
const { FOLLOW_MAX_SECONDS, FOLLOW_PER_HOUR } = await import("@/lib/voice/consent");

const call = (body: unknown = { lang: "sv" }, headers: Record<string, string> = {}) =>
  POST(new NextRequest("https://app.test/api/voice/follow", { method: "POST", body: JSON.stringify(body), headers }));

describe("POST /api/voice/follow", () => {
  beforeEach(() => {
    m.user = { id: "11111111-1111-4111-8111-111111111111" };
    m.dev = null;
    m.env.KILL_SWITCH = false;
    m.rate.mockReset().mockResolvedValue({ data: true, error: null });
    m.reserve.mockReset().mockResolvedValue(true);
    m.mint.mockReset().mockResolvedValue("tok");
  });

  it("mints a short session in the page's language, rate-limited per user and booked first", async () => {
    const res = await call({ lang: "en" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ token: "tok", wsUrl: "wss://el.test/realtime?model_id=scribe_v3_live&language_code=en" });
    expect(m.rate).toHaveBeenCalledWith("mcp_rate_take", { p_key: "voice-follow:11111111-1111-4111-8111-111111111111", p_limit: FOLLOW_PER_HOUR, p_seconds: 3600 });
    expect(m.reserve).toHaveBeenCalledWith(null, (FOLLOW_MAX_SECONDS / 3600) * 0.36);
    expect(m.mint).toHaveBeenCalledWith(FOLLOW_MAX_SECONDS);
  });

  it("refuses before any mint: another site, signed out, off, a bad language, over the limit, over the caps", async () => {
    expect((await call({ lang: "sv" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    m.user = null;
    expect((await call()).status).toBe(401);
    m.user = { id: "u" };
    m.env.KILL_SWITCH = true;
    expect((await call()).status).toBe(503);
    m.env.KILL_SWITCH = false;
    expect((await call({ lang: "de" })).status).toBe(400);
    expect((await call("nope")).status).toBe(400);
    m.rate.mockResolvedValueOnce({ data: false, error: null });
    expect(await (await call()).json()).toEqual({ error: "rate" });
    m.reserve.mockResolvedValueOnce(false);
    expect(await (await call()).json()).toEqual({ error: "busy" });
    expect(m.mint).not.toHaveBeenCalled();
  });

  it("a failed mint is a plain failure (the page then follows sentence by sentence)", async () => {
    m.mint.mockRejectedValueOnce(new Error("mintToken: ElevenLabs 401"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call()).status).toBe(502);
  });

  it("the dev fake books nothing", async () => {
    m.dev = "ws://127.0.0.1:9/v1/speech-to-text/realtime";
    expect((await call()).status).toBe(200);
    expect(m.reserve).not.toHaveBeenCalled();
  });
});
