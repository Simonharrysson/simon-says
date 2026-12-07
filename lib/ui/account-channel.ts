// The tabs of one browser tell each other that the account changed (signed out, or "Byt konto"):
// every signed-in tab then reloads, so nothing of the old account stays in any tab's memory
// (components/auth/SignOutForm.tsx sends, components/views/Freshness.tsx TrackWrites listens).

export const ACCOUNT_CHANNEL = "simon-says-account";

/** Tell the other tabs (best effort; not every browser has BroadcastChannel). */
export function announceAccountChange(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const ch = new BroadcastChannel(ACCOUNT_CHANNEL);
  ch.postMessage("changed");
  ch.close();
}
