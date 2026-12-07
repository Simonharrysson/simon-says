"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Give up after this long (a meeting stuck in `ending`): the page stays as it is. */
const MAX_MS = 15 * 60_000;
/** The wait grows to this while nothing changes (a slow finish costs fewer reads). */
const MAX_WAIT_MS = 30_000;

/**
 * While a meeting is `status` (the Nästa möte card while its notes are being finished: "ending"),
 * asks the server for that meeting's status only (GET /api/meetings/<id>/status, one row as the
 * user), and re-reads the page once, when it changed, so the card turns into the recap by itself.
 *
 * Polling the page itself re-rendered it every 5 s; on a busy server those renders piled up and
 * starved every other request (growth-loop.spec.ts sign-ins took 50 s). Now:
 * - a poll is one small read, and the next waits for the last to answer;
 * - every `ms` for the first minute, then the wait grows (×1.5) to 30 s; a hidden tab skips its turn;
 * - one page refresh when the status changed, then no more polling (the card that shows next is
 *   the new state's, and if the refresh raced the change, a reload shows it);
 * - signed out (401) or gone (404 refreshes once): stop; after 15 min shown: stop (shown again:
 *   it looks at once and starts over).
 */
export function RefreshWhile({ meetingId, status, ms = 5000 }: { meetingId: string; status: string; ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    let started = Date.now();
    let wait = ms;
    let stopped = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      clearTimeout(timer);
      if (stopped || Date.now() - started > MAX_MS) return;
      timer = setTimeout(check, wait);
      if (Date.now() - started > 60_000) wait = Math.min(MAX_WAIT_MS, Math.round(wait * 1.5));
    };
    const check = async () => {
      if (stopped || busy) return;
      if (document.visibilityState !== "visible") return next();
      busy = true;
      try {
        const res = await fetch(`/api/meetings/${meetingId}/status`, { cache: "no-store" });
        if (stopped) return;
        if (res.status === 401) {
          stopped = true; // Signed out: the next navigation goes to the sign-in.
          return;
        }
        const body = (await res.json().catch(() => null)) as { status?: string } | null;
        if (stopped) return;
        if (res.status === 404 || (res.ok && body?.status && body.status !== status)) {
          stopped = true;
          router.refresh();
          return;
        }
      } catch {
        // Offline for a moment: try again next round.
      } finally {
        busy = false;
      }
      next();
    };
    // Shown again (hidden time doesn't count): look now, and start the clock over.
    const onShow = () => {
      if (stopped || document.visibilityState !== "visible") return;
      started = Date.now();
      wait = ms;
      clearTimeout(timer);
      void check();
    };
    document.addEventListener("visibilitychange", onShow);
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [meetingId, status, ms, router]);
  return null;
}
