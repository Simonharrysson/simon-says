// The tabs of one browser tell each other that the account changed (signed out, or "Byt konto"):
// every other signed-in tab then reloads, so nothing of the old account stays in any tab's memory
// (components/auth/SignOutForm.tsx sends, components/views/Freshness.tsx TrackWrites listens).
// A tab ignores its own message (BroadcastChannel delivers to other channels in the same tab too).

const ACCOUNT_CHANNEL = "simon-says-account";

/** This tab, for telling its own messages apart. */
const TAB = Math.random().toString(36).slice(2);

/** Tell the other tabs (best effort; not every browser has BroadcastChannel). */
export function announceAccountChange(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const ch = new BroadcastChannel(ACCOUNT_CHANNEL);
  ch.postMessage({ from: TAB });
  ch.close();
}

/** Runs `then` when another tab says the account changed. */
export function onAccountChange(then: () => void): void {
  if (typeof BroadcastChannel === "undefined") return;
  new BroadcastChannel(ACCOUNT_CHANNEL).onmessage = (e: MessageEvent<{ from?: string }>) => {
    if (e.data?.from !== TAB) then();
  };
}
