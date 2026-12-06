import { createHash, randomBytes } from "node:crypto";
import { SCHEME } from "./config";

// The app's side of the browser sign-in (server: lib/desktop/auth.ts, migration 0103). The app makes
// a PKCE verifier, opens the system browser at /appen/logga-in?c=<SHA-256 challenge>, and waits for
// simonsays://auth?code=…. It then posts code + verifier to /api/desktop/auth/redeem inside its own
// window. The verifier never leaves this process except in that POST body; nothing here is logged.

/** How long the app waits for the browser to come back (the person may need to sign in first). */
export const PENDING_TTL_MS = 10 * 60 * 1000;

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function newPkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier, "ascii").digest("base64url") };
}

/** The confirm page in the browser. */
export function signInPageUrl(origin: string, challenge: string): string {
  return `${origin}/appen/logga-in?c=${encodeURIComponent(challenge)}`;
}

/** simonsays://auth?code=ssd_… → the code; anything else → null. */
export function codeFromDeepLink(link: string): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== `${SCHEME}:` || u.hostname !== "auth") return null;
  const code = u.searchParams.get("code");
  return code && /^ssd_[A-Za-z0-9_-]{43}$/.test(code) ? code : null;
}

/** The deep link among a second instance's arguments, if any. */
export function deepLinkInArgv(argv: readonly string[]): string | null {
  return argv.find((a) => a.startsWith(`${SCHEME}://`)) ?? null;
}

/** After the first code arrives, the verifier is kept this long more (a code lives 120 s on the server). */
export const AFTER_CODE_MS = 120 * 1000;

/**
 * One sign-in at a time. The verifier waits here for its code. A stray or failed deep link doesn't
 * spend it: it stays until a redeem succeeds (done()) or 120 s after the first code arrived.
 */
export class PendingSignIn {
  private pending: { verifier: string; until: number } | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  start(): Pkce {
    const pkce = newPkce();
    this.pending = { verifier: pkce.verifier, until: this.now() + PENDING_TTL_MS };
    return pkce;
  }

  /** The verifier for a code that just arrived (null when none is waiting or it has expired). */
  forCode(): string | null {
    const p = this.pending;
    if (!p) return null;
    const now = this.now();
    if (now >= p.until) {
      this.pending = null;
      return null;
    }
    p.until = Math.min(p.until, now + AFTER_CODE_MS);
    return p.verifier;
  }

  /** The sign-in finished: forget the verifier. */
  done(): void {
    this.pending = null;
  }
}

/** Did the redeem end signed in? It lands on /hem; a refusal carries `fel=app`. */
export function redeemSucceeded(finalUrl: string, origin: string): boolean {
  try {
    const u = new URL(finalUrl);
    return u.origin === origin && u.pathname === "/hem" && !u.searchParams.has("fel");
  } catch {
    return false;
  }
}

/** The redeem POST: body and headers for webContents.loadURL (the header proves it is the app). */
export function redeemRequest(origin: string, code: string, verifier: string) {
  return {
    url: `${origin}/api/desktop/auth/redeem`,
    body: new URLSearchParams({ code, verifier }).toString(),
    extraHeaders: "Content-Type: application/x-www-form-urlencoded\nX-Simon-Says-App: 1\n",
  };
}
