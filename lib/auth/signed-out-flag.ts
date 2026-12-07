import "server-only";
import { cookies } from "next/headers";
import { SIGNED_OUT_COOKIE } from "@/lib/ui/account-channel";

/**
 * After a sign-out: a short-lived, readable flag for the page the browser lands on
 * (components/auth/AccountChanged.tsx), which then tells this browser's other tabs the account
 * changed. Set only once the session is gone, so no tab can reload into the old account. Best
 * effort: outside a request (tests) it does nothing.
 */
export async function flagSignedOut(): Promise<void> {
  try {
    (await cookies()).set(SIGNED_OUT_COOKIE, "1", { path: "/", maxAge: 120, sameSite: "lax", httpOnly: false });
  } catch {
    // No request scope.
  }
}
