import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testEnv } from "@/test/env";

// In-memory cookie jar standing in for next/headers cookies().
type Jar = Map<string, { value: string; options?: Record<string, unknown> }>;
const jar = vi.hoisted(() => new Map() as Jar);
const sets = vi.hoisted(() => [] as { name: string; value: string; options?: Record<string, unknown> }[]);

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, c]) => ({ name, value: c.value })),
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      sets.push({ name, value, options });
      if (value === "" || options?.maxAge === 0) jar.delete(name);
      else jar.set(name, { value, options });
    },
  }),
}));

const google = vi.hoisted(() => ({
  storeGoogleToken: vi.fn(),
  hasGoogleToken: vi.fn(),
  storeImportToken: vi.fn(),
  storeCalendarToken: vi.fn(),
}));
vi.mock("@/lib/google/client", () => google);
const admin = vi.hoisted(() => ({ deleteUser: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ auth: { admin: { deleteUser: admin.deleteUser } } }) }));

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (sub: string) =>
  `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub, exp: Math.floor(Date.now() / 1000) + 3600, aud: "authenticated", role: "authenticated" })}.sig`;
const user = { id: "u1", aud: "authenticated", email: "simon@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-11-24T00:00:00Z" };
const DRIVE = "openid https://www.googleapis.com/auth/drive.file";

let grantedScope = DRIVE;
// The user the code exchange signs in (another Google account at consent → another user).
let exchanged: { id: string; email: string; created_at?: string } = { id: "u1", email: "simon@example.com" };
let providerRefresh: string | undefined = "1//google-refresh";
let savedLocale: string | null = null;

beforeAll(() => {
  Object.assign(process.env, testEnv);
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/auth/v1/token")) {
      return Response.json({
        access_token: jwt(exchanged.id),
        refresh_token: "supabase-refresh",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { ...user, ...exchanged },
        provider_token: "ya29.google-access",
        ...(providerRefresh ? { provider_refresh_token: providerRefresh } : {}),
      });
    }
    if (url.includes("/auth/v1/user")) return Response.json(user);
    if (url.includes("/auth/v1/logout")) return new Response(null, { status: 204 });
    if (url.includes("tokeninfo")) return Response.json({ scope: grantedScope });
    // The account's saved UI language (0043): none unless a test sets one.
    if (url.includes("/rest/v1/user_settings")) return Response.json(savedLocale ? { locale: savedLocale } : null, { status: savedLocale ? 200 : 406 });
    throw new Error(`unexpected fetch ${init?.method ?? "GET"} ${url}`);
  });
});

beforeEach(() => {
  jar.clear();
  sets.length = 0;
  grantedScope = DRIVE;
  exchanged = { id: "u1", email: "simon@example.com" };
  admin.deleteUser.mockReset().mockResolvedValue({ error: null });
  google.storeImportToken.mockReset().mockResolvedValue(undefined);
  google.storeCalendarToken.mockReset().mockResolvedValue(undefined);
  providerRefresh = "1//google-refresh";
  google.storeGoogleToken.mockReset().mockResolvedValue(undefined);
  google.hasGoogleToken.mockReset().mockResolvedValue(false);
  // PKCE verifier left by the login server action.
  jar.set("sb-example-auth-token-code-verifier", { value: JSON.stringify("verifier") });
});

const { GET } = await import("./route");

const call = (query = "") =>
  GET(
    new NextRequest(`https://simonsays.example/auth/callback?code=abc${query}`, {
      // A forged Host header is ignored: redirects use APP_URL (https://example.com in tests).
      headers: { host: "evil.example", "x-forwarded-host": "evil.example" },
    }),
  );

const decode = (v: string) => (v.startsWith("base64-") ? Buffer.from(v.slice(7), "base64url").toString() : v);
const sessionCookies = () => [...jar].filter(([name]) => /^sb-example-auth-token(\.\d+)?$/.test(name));

describe("auth callback", () => {
  it("signs in with identity only: no Google token stored, a session cookie without provider tokens, httpOnly", async () => {
    grantedScope = "openid email profile";
    const res = await call();
    expect(res.headers.get("location")).toBe("https://example.com/");
    expect(google.storeGoogleToken).not.toHaveBeenCalled();
    expect(google.storeImportToken).not.toHaveBeenCalled();
    expect(google.storeCalendarToken).not.toHaveBeenCalled();

    const session = sessionCookies();
    expect(session.length).toBeGreaterThan(0);
    for (const [, c] of session) expect(c.options?.httpOnly).toBe(true);
    const finalSession = session.map(([, c]) => decode(c.value)).join("");
    expect(finalSession).toContain("supabase-refresh");
    expect(finalSession).not.toContain("provider_");

    // Every cookie value written during the request, decoded, too: none carries Google tokens
    // once the response is built (the last write per name wins).
    const last = new Map(sets.map((s) => [s.name, s.value]));
    for (const value of last.values()) {
      expect(decode(value)).not.toContain("provider_");
      expect(decode(value)).not.toContain("google-refresh");
    }
  });

  it("no refresh token from Google (the usual case now): still signed in", async () => {
    grantedScope = "openid email profile";
    providerRefresh = undefined;
    const res = await call();
    expect(res.headers.get("location")).toBe("https://example.com/");
    expect(sessionCookies().length).toBeGreaterThan(0);
    expect(google.storeGoogleToken).not.toHaveBeenCalled();
  });

  it("someone who granted drive.file before: signed in, and their stored Drive token is never replaced", async () => {
    // Google may still report the earlier grant (and even send a refresh token): nothing is written.
    grantedScope = DRIVE;
    const res = await call();
    expect(res.headers.get("location")).toBe("https://example.com/");
    expect(sessionCookies().length).toBeGreaterThan(0);
    expect(google.storeGoogleToken).not.toHaveBeenCalled();
    expect(google.hasGoogleToken).not.toHaveBeenCalled();
  });

  it("copies the account's saved UI language into the lang cookie", async () => {
    savedLocale = "en";
    try {
      const res = await call();
      expect(res.headers.get("location")).toBe("https://example.com/");
      expect(res.cookies.get("lang")?.value).toBe("en");
    } finally {
      savedLocale = null;
    }
    const res = await call();
    expect(res.cookies.get("lang")).toBeUndefined();
  });

  it("returns to a safe next path (invite link) and ignores an unsafe one", async () => {
    let res = await call("&next=%2Fjoin%2FAbc-1_x");
    expect(res.headers.get("location")).toBe("https://example.com/join/Abc-1_x");
    jar.set("sb-example-auth-token-code-verifier", { value: JSON.stringify("verifier") });
    res = await call("&next=%2F%2Fevil.com");
    expect(res.headers.get("location")).toBe("https://example.com/");
  });

  describe("keeps the invite", () => {
    const INVITE = "&next=%2Fjoin%2FAbc-1_x";
    const LOGIN = (fel: string) => `https://example.com/login?fel=${fel}&next=%2Fjoin%2FAbc-1_x`;

    it("no Drive granted: straight back to the invite, signed in", async () => {
      grantedScope = "openid email";
      expect((await call(INVITE)).headers.get("location")).toBe("https://example.com/join/Abc-1_x");
      expect(sessionCookies().length).toBeGreaterThan(0);
    });

    it("cancelled or missing code", async () => {
      const get = (q: string) => GET(new NextRequest(`https://simonsays.example/auth/callback?${q}`));
      expect((await get("error=access_denied&next=%2Fjoin%2FAbc-1_x")).headers.get("location")).toBe(LOGIN("avbrutet"));
      expect((await get("next=%2Fjoin%2FAbc-1_x")).headers.get("location")).toBe(LOGIN("kod"));
    });

    it.each(["%2F%2Fevil.com", "https%3A%2F%2Fevil.com", "%2F%5Cevil.com", "%2Fa%3Fb%3D%5Cevil"])(
      "drops an unsafe next (%s) from the redirects",
      async (bad) => {
        grantedScope = "openid email";
        expect((await call(`&next=${bad}`)).headers.get("location")).toBe("https://example.com/");
        const cancelled = await GET(new NextRequest(`https://simonsays.example/auth/callback?error=access_denied&next=${bad}`));
        expect(cancelled.headers.get("location")).toBe("https://example.com/login?fel=avbrutet");
      },
    );
  });

  describe("the person's own Drive at the moment of use (atkomst=drivefil)", () => {
    const BACK = "&next=%2Forgs%2F00000000-0000-4000-8000-000000000001%3Fflik%3Dinstallningar&atkomst=drivefil";
    const PAGE = "https://example.com/orgs/00000000-0000-4000-8000-000000000001?flik=installningar";
    const signedIn = async () => {
      grantedScope = "openid email profile";
      await call();
      google.storeGoogleToken.mockClear();
      jar.set("sb-example-auth-token-code-verifier", { value: JSON.stringify("verifier") });
    };

    it("granted: the drive.file token is stored for this user; back with drivefil=ok; no token in a cookie", async () => {
      await signedIn();
      grantedScope = DRIVE;
      const res = await call(BACK);
      expect(res.headers.get("location")).toBe(`${PAGE}&drivefil=ok`);
      expect(google.storeGoogleToken).toHaveBeenCalledWith("u1", "1//google-refresh", DRIVE);
      expect(google.storeImportToken).not.toHaveBeenCalled();
      expect(google.storeCalendarToken).not.toHaveBeenCalled();
      const last = new Map(sets.map((x) => [x.name, x.value]));
      for (const value of last.values()) expect(decode(value)).not.toContain("google-refresh");
    });

    it("storing the token fails: drivefil=fel, still signed in as themselves", async () => {
      await signedIn();
      grantedScope = DRIVE;
      google.storeGoogleToken.mockRejectedValue(new Error("db down"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await call(BACK)).headers.get("location")).toBe(`${PAGE}&drivefil=fel`);
      const session = sessionCookies().map(([, c]) => decode(c.value)).join("");
      expect(session).toContain('"id":"u1"');
      expect(session).not.toContain("provider_");
    });

    it("Drive unticked: drivefil=nej, still signed in, nothing stored", async () => {
      await signedIn();
      grantedScope = "openid email profile";
      expect((await call(BACK)).headers.get("location")).toBe(`${PAGE}&drivefil=nej`);
      expect(sessionCookies().length).toBeGreaterThan(0);
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
    });

    it("granted without a refresh token: drivefil=fel, nothing stored", async () => {
      await signedIn();
      grantedScope = DRIVE;
      providerRefresh = undefined;
      expect((await call(BACK)).headers.get("location")).toBe(`${PAGE}&drivefil=fel`);
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
    });

    it("another Google account: drivefil=konto, the user's own session restored, nothing stored", async () => {
      await signedIn();
      grantedScope = DRIVE;
      exchanged = { id: "u2", email: "other@example.com" };
      expect((await call(BACK)).headers.get("location")).toBe(`${PAGE}&drivefil=konto`);
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
      const session = sessionCookies().map(([, c]) => decode(c.value)).join("");
      expect(session).toContain('"id":"u1"');
      expect(session).not.toContain('"id":"u2"');
    });

    it("another Google account that had no user here: the user the exchange just created is deleted again", async () => {
      await signedIn();
      grantedScope = DRIVE;
      exchanged = { id: "u-stray", email: "privat@example.com", created_at: new Date().toISOString() };
      expect((await call(BACK)).headers.get("location")).toBe(`${PAGE}&drivefil=konto`);
      expect(admin.deleteUser).toHaveBeenCalledWith("u-stray");
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
    });

    it("another Google account that already had a user here: never deleted", async () => {
      await signedIn();
      grantedScope = DRIVE;
      exchanged = { id: "u2", email: "other@example.com", created_at: "2026-01-01T00:00:00Z" };
      expect((await call(BACK)).headers.get("location")).toBe(`${PAGE}&drivefil=konto`);
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });

    it("cancelled by a signed-in user: back with drivefil=nej", async () => {
      await signedIn();
      const res = await GET(new NextRequest(`https://simonsays.example/auth/callback?error=access_denied${BACK}`));
      expect(res.headers.get("location")).toBe(`${PAGE}&drivefil=nej`);
    });

    it("an unsafe next ignores the flag: a plain sign-in, nothing stored", async () => {
      grantedScope = DRIVE;
      const res = await call("&next=%2F%2Fevil.com&atkomst=drivefil");
      expect(res.headers.get("location")).toBe("https://example.com/");
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
    });
  });

  describe("the protocol import's drive.readonly consent (atkomst=drive)", () => {
    const READONLY = `${DRIVE} https://www.googleapis.com/auth/drive.readonly`;
    const BACK = "&next=%2Forgs%2F00000000-0000-4000-8000-000000000001%2Fprotokoll&atkomst=drive";
    const IMPORT = "https://example.com/orgs/00000000-0000-4000-8000-000000000001/protokoll";
    // The admin is signed in before asking for the extra access.
    const signedIn = async () => {
      await call();
      google.storeGoogleToken.mockClear();
      jar.set("sb-example-auth-token-code-verifier", { value: JSON.stringify("verifier") });
    };

    it("granted: the token goes to the import's own store; the sign-in token is untouched", async () => {
      await signedIn();
      grantedScope = READONLY;
      const res = await call(BACK);
      expect(res.headers.get("location")).toBe(`${IMPORT}?drive=ok`);
      expect(google.storeImportToken).toHaveBeenCalledWith("u1", "1//google-refresh", READONLY);
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
      const last = new Map(sets.map((x) => [x.name, x.value]));
      for (const value of last.values()) expect(decode(value)).not.toContain("google-refresh");
    });

    it("granted without a refresh token: drive=fel, nothing stored", async () => {
      await signedIn();
      grantedScope = READONLY;
      providerRefresh = undefined;
      expect((await call(BACK)).headers.get("location")).toBe(`${IMPORT}?drive=fel`);
      expect(google.storeImportToken).not.toHaveBeenCalled();
    });

    it("readonly unticked in Google's consent: drive=nej, still signed in, nothing stored", async () => {
      await signedIn();
      const res = await call(BACK);
      expect(res.headers.get("location")).toBe(`${IMPORT}?drive=nej`);
      expect(sessionCookies().length).toBeGreaterThan(0);
      expect(google.storeImportToken).not.toHaveBeenCalled();
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
    });

    it("another Google account at consent: that session is signed out, the admin's restored, drive=konto, nothing stored", async () => {
      await signedIn();
      grantedScope = READONLY;
      exchanged = { id: "u2", email: "other@example.com" };
      const res = await call(BACK);
      expect(res.headers.get("location")).toBe(`${IMPORT}?drive=konto`);
      expect(google.storeImportToken).not.toHaveBeenCalled();
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
      const session = sessionCookies().map(([, c]) => decode(c.value)).join("");
      expect(session).toContain('"id":"u1"');
      expect(session).not.toContain('"id":"u2"');
    });

    it("no session before the consent: the login page, nothing stored", async () => {
      grantedScope = READONLY;
      const res = await call(BACK);
      expect(res.headers.get("location")).toContain("https://example.com/login?fel=kod");
      expect(google.storeImportToken).not.toHaveBeenCalled();
    });

    it("cancelled by a signed-in admin: back to the import (drive=nej), not to the login page", async () => {
      await signedIn();
      const res = await GET(new NextRequest(`https://simonsays.example/auth/callback?error=access_denied${BACK}`));
      expect(res.headers.get("location")).toBe(`${IMPORT}?drive=nej`);
    });

    it("cancelled without a session: the usual login error", async () => {
      const res = await GET(new NextRequest(`https://simonsays.example/auth/callback?error=access_denied${BACK}`));
      expect(res.headers.get("location")).toBe(`https://example.com/login?fel=avbrutet&next=${encodeURIComponent("/orgs/00000000-0000-4000-8000-000000000001/protokoll")}`);
    });

    it("an unsafe next ignores the flag", async () => {
      grantedScope = READONLY;
      const res = await call("&next=%2F%2Fevil.com&atkomst=drive");
      expect(res.headers.get("location")).toBe("https://example.com/");
    });
  });
  describe("Koppla kalender: the calendar.readonly consent (atkomst=kalender)", () => {
    const CAL = "openid email profile https://www.googleapis.com/auth/calendar.readonly";
    const BACK = "&next=%2Finstallningar&atkomst=kalender";
    const signedIn = async () => {
      await call();
      google.storeGoogleToken.mockClear();
      jar.set("sb-example-auth-token-code-verifier", { value: JSON.stringify("verifier") });
    };

    it("granted: the token goes to the calendar's own store; nothing else is stored", async () => {
      await signedIn();
      grantedScope = CAL;
      const res = await call(BACK);
      expect(res.headers.get("location")).toBe("https://example.com/installningar?kalender=ok");
      expect(google.storeCalendarToken).toHaveBeenCalledWith("u1", "1//google-refresh", CAL);
      expect(google.storeGoogleToken).not.toHaveBeenCalled();
      expect(google.storeImportToken).not.toHaveBeenCalled();
      const last = new Map(sets.map((x) => [x.name, x.value]));
      for (const value of last.values()) expect(decode(value)).not.toContain("google-refresh");
    });

    it("drive.readonly granted on a calendar consent is not a calendar grant: kalender=nej", async () => {
      await signedIn();
      grantedScope = `${DRIVE} https://www.googleapis.com/auth/drive.readonly`;
      expect((await call(BACK)).headers.get("location")).toBe("https://example.com/installningar?kalender=nej");
      expect(google.storeCalendarToken).not.toHaveBeenCalled();
      expect(google.storeImportToken).not.toHaveBeenCalled();
    });

    it("another Google account: kalender=konto, the user's own session restored, nothing stored", async () => {
      await signedIn();
      grantedScope = CAL;
      exchanged = { id: "u2", email: "other@example.com" };
      expect((await call(BACK)).headers.get("location")).toBe("https://example.com/installningar?kalender=konto");
      expect(google.storeCalendarToken).not.toHaveBeenCalled();
      const session = sessionCookies().map(([, c]) => decode(c.value)).join("");
      expect(session).toContain('"id":"u1"');
    });

    it("cancelled by a signed-in user: back with kalender=nej", async () => {
      await signedIn();
      const res = await GET(new NextRequest(`https://simonsays.example/auth/callback?error=access_denied${BACK}`));
      expect(res.headers.get("location")).toBe("https://example.com/installningar?kalender=nej");
    });
  });
});
