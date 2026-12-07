import "server-only";
import { cookies } from "next/headers";
import { accountTag, SIGNED_OUT_COOKIE } from "@/lib/ui/account-channel";

/**
 * After a sign-out: a short-lived, readable flag for the page the browser lands on
 * (components/auth/AccountChanged.tsx), which then tells this browser's other tabs the account
 * changed. Set only once the session is gone, so no tab can reload into the old account. Best
 * effort: outside a request (tests) it does nothing. `accountId` is the account signed out (its
 * tag goes in the flag, so a page of that account still loading knows to reload); none, no flag.
 */
export async function flagSignedOut(accountId: string | null | undefined): Promise<void> {
  if (!accountId) return;
  try {
    (await cookies()).set(SIGNED_OUT_COOKIE, accountTag(accountId), {
      path: "/",
      maxAge: 120,
      sameSite: "lax",
      httpOnly: false,
      secure: process.env.NODE_ENV === "production",
    });
  } catch {
    // No request scope.
  }
}
