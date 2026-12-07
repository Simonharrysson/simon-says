"use client";

import { useEffect } from "react";
import { consumeSignedOutFlag } from "@/lib/ui/account-channel";

/**
 * On public pages: if this page is where a sign-out landed (its flag cookie, set by the server
 * action after the session was gone), tell this browser's other tabs (lib/ui/account-channel.ts)
 * and drop the flag. Checked after every render, not just the first: "Byt konto" on /join and /in
 * redirects back to the same page, which re-renders this without mounting it again.
 */
export function AccountChanged() {
  useEffect(() => {
    consumeSignedOutFlag();
  });
  useEffect(() => {
    const onShow = () => consumeSignedOutFlag();
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("focus", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);
  return null;
}
