"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * While a meeting is `status` (the Nästa möte card while its notes are being finished: "ending"),
 * asks the server every `ms` for that meeting's status only (GET /api/meetings/<id>/status, one
 * row as the user), and re-reads the page once it changed, so the card turns into the recap by
 * itself.
 *
 * Polling the page itself re-rendered it every 5 s (and each refresh made the rail render its
 * sections ahead again); on a busy server those renders piled up and starved every other request
 * (growth-loop.spec.ts sign-ins took 50 s). Now a poll costs one small read, the next waits for the
 * last to answer, and a hidden tab skips its turn.
 */
export function RefreshWhile({ meetingId, status, ms = 5000 }: { meetingId: string; status: string; ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const next = () => {
      if (!stopped) timer = setTimeout(check, ms);
    };
    const check = async () => {
      if (stopped) return;
      if (document.visibilityState !== "visible") return next();
      try {
        const res = await fetch(`/api/meetings/${meetingId}/status`, { cache: "no-store" });
        const body = (await res.json().catch(() => null)) as { status?: string } | null;
        // Changed (or gone): the page shows what it is now (this card then unmounts; if the read
        // raced the change, the next round asks again).
        if (!stopped && (res.status === 404 || (res.ok && body?.status && body.status !== status))) router.refresh();
      } catch {
        // Offline for a moment: try again next round.
      }
      next();
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [meetingId, status, ms, router]);
  return null;
}
