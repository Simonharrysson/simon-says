import { beforeEach, describe, expect, it, vi } from "vitest";

// The token for following a reader (Konto → Din röst): everything around the route is mocked;
// nothing leaves.

const UID = "11111111-1111-4111-8111-111111111111";
const m = vi.hoisted(() => ({
  user: { id: "11111111-1111-4111-8111-111111111111" } as { id: string } | null,
  rpc: vi.fn(),
  hour: { data: true, error: null } as { data: unknown; error: { message: string } | null },
  day: { data: true, error: null } as { data: unknown; error: { message: string } | null },
  spend: { data: true, error: null } as { data: unknown; error: { message: string } | null },
  mint: vi.fn(),
  dev: null as string | null,
  env: {
    KILL_SWITCH: false,
    ELEVENLABS_USD_PER_HOUR: 0.36,
    GLOBAL_DAILY_HOURS: 30,
    GLOBAL_DAILY_USD: 25,
    PYANNOTE_API_KEY: "py" as string | undefined,
    PYANNOTE_USD_PER_VOICEPRINT: 0.017 as number | undefined,
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: m.user } }) } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/env", () => ({ getEnv: () => m.env }));
vi.mock("@/lib/origin", () => ({ crossSite: (h: Headers) => h.get("sec-fetch-site") === "cross-site" }));
vi.mock("@/lib/elevenlabs/token", () => ({
  mintToken: m.mint,
  devWsOverride: () => m.dev,
  followWsUrl: () => "wss://el.test/realtime?model_id=scribe_v3_live&multilang_mode=true",
}));

const { POST } = await import("./route");
const { NextRequest } = await import("next/server");
const { FOLLOW_MAX_SECONDS, FOLLOW_PER_DAY, FOLLOW_PER_HOUR } = await import("@/lib/voice/consent");

const call = (headers: Record<string, string> = {}) => POST(new NextRequest("https://app.test/api/voice/follow", { method: "POST", headers }));
const names = () => m.rpc.mock.calls.map((c) => (c[0] === "mcp_rate_take" ? (c[1] as { p_key: string }).p_key : c[0]));

describe("POST /api/voice/follow", () => {
  beforeEach(() => {
    m.user = { id: UID };
    m.dev = null;
    Object.assign(m.env, { KILL_SWITCH: false, PYANNOTE_API_KEY: "py", PYANNOTE_USD_PER_VOICEPRINT: 0.017 });
    m.hour = { data: true, error: null };
    m.day = { data: true, error: null };
    m.spend = { data: true, error: null };
    m.rpc.mockReset().mockImplementation(async (fn: string, args: { p_key?: string }) => {
      if (fn === "reserve_follow_spend") return m.spend;
      return args.p_key?.startsWith("voice-follow-day:") ? m.day : m.hour;
    });
    m.mint.mockReset().mockResolvedValue("tok");
  });

  it("mints a short multilang session, rate-limited per user an hour and a day, booked in the transcription ledger first", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ token: "tok", wsUrl: "wss://el.test/realtime?model_id=scribe_v3_live&multilang_mode=true" });
    expect(m.rpc).toHaveBeenCalledWith("mcp_rate_take", { p_key: `voice-follow:${UID}`, p_limit: FOLLOW_PER_HOUR, p_seconds: 3600 });
    expect(m.rpc).toHaveBeenCalledWith("mcp_rate_take", { p_key: `voice-follow-day:${UID}`, p_limit: FOLLOW_PER_DAY, p_seconds: 86_400 });
    // ElevenLabs' ledger and caps (like a meeting's transcription), never pyannote's voice cap.
    expect(m.rpc).toHaveBeenCalledWith("reserve_follow_spend", {
      p_seconds: FOLLOW_MAX_SECONDS,
      p_usd: (FOLLOW_MAX_SECONDS / 3600) * 0.36,
      p_global_day_cap_secs: 30 * 3600,
      p_global_usd_cap: 25,
    });
    expect(names().at(-1)).toBe("reserve_follow_spend");
    expect(m.mint).toHaveBeenCalledWith(FOLLOW_MAX_SECONDS);
  });

  it("30 a day on top of 15 an hour", () => {
    expect(FOLLOW_PER_DAY).toBe(30);
    expect(FOLLOW_PER_HOUR).toBe(15);
  });

  it("refuses before any mint: another site, signed out, over the hour, over the day, over the caps", async () => {
    expect((await call({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    m.user = null;
    expect((await call()).status).toBe(401);
    m.user = { id: UID };
    m.hour = { data: false, error: null };
    expect(await (await call()).json()).toEqual({ error: "rate" });
    m.hour = { data: true, error: null };
    m.day = { data: false, error: null };
    const day = await call();
    expect(day.status).toBe(429);
    expect(await day.json()).toEqual({ error: "rate" });
    m.day = { data: true, error: null };
    m.spend = { data: false, error: null };
    const busy = await call();
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({ error: "busy" });
    expect(m.mint).not.toHaveBeenCalled();
  });

  it("off (503) exactly when adding a voice is off: kill switch, no pyannote key, or no voiceprint price", async () => {
    for (const off of [{ KILL_SWITCH: true }, { PYANNOTE_API_KEY: undefined }, { PYANNOTE_USD_PER_VOICEPRINT: undefined }]) {
      Object.assign(m.env, { KILL_SWITCH: false, PYANNOTE_API_KEY: "py", PYANNOTE_USD_PER_VOICEPRINT: 0.017 }, off);
      const res = await call();
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "off" });
    }
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.mint).not.toHaveBeenCalled();
  });

  it("a failed limiter or booking is a plain failure, never a mint", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.day = { data: null, error: { message: "boom" } };
    expect((await call()).status).toBe(500);
    m.day = { data: true, error: null };
    m.spend = { data: null, error: { message: "boom" } };
    expect((await call()).status).toBe(500);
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
    expect(names()).not.toContain("reserve_follow_spend");
  });
});
