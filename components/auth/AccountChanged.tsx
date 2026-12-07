"use client";

import { useEffect } from "react";
import { releaseAccount, SIGNED_OUT_COOKIE } from "@/lib/ui/account-channel";

/**
 * On public pages: if this page is where a sign-out landed (its flag cookie, set by the server
 * action after the session was gone), tell this browser's other tabs (lib/ui/account-channel.ts)
 * and drop the flag.
 */
export function AccountChanged() {
  useEffect(() => {
    if (!document.cookie.split("; ").some((c) => c === `${SIGNED_OUT_COOKIE}=1`)) return;
    document.cookie = `${SIGNED_OUT_COOKIE}=; path=/; max-age=0; samesite=lax`;
    releaseAccount();
  }, []);
  return null;
}
