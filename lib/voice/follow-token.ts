// Konto → "Din röst": the live transcript's token (/api/voice/follow), asked for ahead of time. The
// reading is followed only once the transcript is connected, and asking for the token takes a round
// trip through our server and ElevenLabs (often most of a second): asked for when the person shows
// they are about to read (ticks the consent, points at "Testa"), it is ready by the time they press
// record. Only the token is fetched early, never the session: the session's 35 s clock and its cost
// start when the recording connects. One token at a time per page: a second tick, or pointing again,
// reuses the one asked for, and recording takes it (the next recording asks for a fresh one). So a
// token asked for and never used is at most one 35 s booking per visit, under the same per-user
// limits and spend caps as every follow session (the route books it, never the browser).

export interface FollowGrant {
  token: string;
  wsUrl: string;
}

/** What asking gave: a grant, a refusal (rate, off, busy, failed: the server answered), or no answer at all. */
export type FollowAnswer = { grant: FollowGrant } | { refused: true } | { network: true };

/** ElevenLabs' single-use token is good for 15 minutes; past this it is asked for again. */
export const TOKEN_MAX_AGE_MS = 10 * 60_000;
/** No answer this long (longer than the server's 10 s mint timeout): no transcript this time. */
export const TOKEN_TIMEOUT_MS = 12_000;

/** POST /api/voice/follow. */
export async function askFollowToken(): Promise<FollowAnswer> {
  try {
    const res = await fetch("/api/voice/follow", { method: "POST", signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS) });
    const body = (await res.json().catch(() => ({}))) as { token?: unknown; wsUrl?: unknown };
    if (res.ok && typeof body.token === "string" && typeof body.wsUrl === "string") return { grant: { token: body.token, wsUrl: body.wsUrl } };
    // Any answer from the server counts: asking again would only take another of the user's sessions.
    return { refused: true };
  } catch (e) {
    // Timed out: the server may have minted (and booked) it already, so never asked again.
    if ((e as Error)?.name === "TimeoutError") return { refused: true };
    return { network: true };
  }
}

export interface FollowTokens {
  /** Ask now, unless a fresh ask is already there. */
  prefetch(): void;
  /** The token for a recording that starts now: the one asked for ahead, or asked for now. Null: none. */
  take(): Promise<FollowGrant | null>;
}

export function followTokens(ask: () => Promise<FollowAnswer> = askFollowToken, now: () => number = Date.now): FollowTokens {
  let pending: { answer: Promise<FollowAnswer>; at: number } | null = null;
  const fresh = () => pending !== null && now() - pending.at <= TOKEN_MAX_AGE_MS;
  return {
    prefetch() {
      if (!fresh()) pending = { answer: ask(), at: now() };
    },
    async take() {
      const ahead = fresh() ? pending!.answer : null;
      pending = null;
      let answer = await (ahead ?? ask());
      // Asked ahead but the network was away then: once more, now.
      if ("network" in answer && ahead) answer = await ask();
      return "grant" in answer ? answer.grant : null;
    },
  };
}
