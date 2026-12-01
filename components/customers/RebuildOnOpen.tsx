"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/** The customer's page (0086): out-of-date briefs are rebuilt once in the background, then the page refreshes. */
export function RebuildOnOpen({ orgId, stale }: { orgId: string; stale: boolean }) {
  const router = useRouter();
  const started = useRef(false);
  useEffect(() => {
    if (!stale || started.current) return;
    started.current = true;
    void fetch(`/api/orgs/${orgId}/briefs`, { method: "POST" })
      .then((r) => r.json())
      .then((j: { fresh?: boolean }) => j?.fresh && router.refresh())
      .catch(() => {});
  }, [stale, orgId, router]);
  return null;
}
