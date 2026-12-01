"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

/**
 * Re-reads the page every `ms` while mounted (in the background, keeping what shows): the Nästa
 * möte card while a meeting's notes are being finished, so it turns into the recap by itself.
 *
 * The next read waits for the previous one to land. A fixed interval started a new server render
 * every 5 s however long the last took: on a busy server (renders of 10-20 s) they piled up, each
 * slowing the next, and starved every other request (growth-loop.spec.ts sign-ins took 50 s).
 */
export function RefreshWhile({ ms = 5000 }: { ms?: number }) {
  const router = useRouter();
  const [reading, startReading] = useTransition();
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (reading) return;
    const t = setTimeout(() => {
      if (document.visibilityState === "visible") startReading(() => router.refresh());
      // A hidden tab skips this read and tries again after the next wait.
      setRound((r) => r + 1);
    }, ms);
    return () => clearTimeout(t);
  }, [reading, round, ms, router]);
  return null;
}
