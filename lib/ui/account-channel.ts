// The tabs of one browser keep to one account. Each signed-in tab (the app layout's TrackWrites)
// claims its account id in localStorage; when another tab changes it (someone else signed in) or
// removes it (signed out), every other signed-in tab reloads, so nothing of the old account stays
// in any tab's memory. The change is made only after it really happened:
// - signing in: the first signed-in page of the new account claims it;
// - signing out ("Logga ut", "Byt konto"): the server action sets a short flag cookie
//   (lib/auth/signed-out-flag.ts) and the page it lands on removes the claim
//   (components/auth/AccountChanged.tsx).
// A tab that was hidden or missed the event checks again when it is shown.

const KEY = "simon-says-account";
/** The flag cookie a sign-out sets for the page it lands on. */
export const SIGNED_OUT_COOKIE = "ss_utloggad";

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** This tab shows `accountId`'s data: claim it, and reload when another tab changes the account. */
export function holdAccount(accountId: string, reload: () => void): () => void {
  // Signed in again: a sign-out's flag left behind must not later release this account's claim.
  dropFlag();
  try {
    if (read() !== accountId) window.localStorage.setItem(KEY, accountId);
  } catch {
    return () => undefined;
  }
  const check = () => {
    if (read() !== accountId) reload();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) check();
  };
  const onShow = () => {
    if (document.visibilityState === "visible") check();
  };
  window.addEventListener("storage", onStorage);
  document.addEventListener("visibilitychange", onShow);
  return () => {
    window.removeEventListener("storage", onStorage);
    document.removeEventListener("visibilitychange", onShow);
  };
}

/** Signed out in this browser: every tab that held an account reloads. */
export function releaseAccount(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // No storage: nothing to tell.
  }
}

function hasFlag(): boolean {
  return document.cookie.split("; ").some((c) => c === `${SIGNED_OUT_COOKIE}=1`);
}

function dropFlag(): void {
  if (hasFlag()) document.cookie = `${SIGNED_OUT_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

/** A sign-out landed on this page (its flag cookie): drop the flag and release the account. */
export function consumeSignedOutFlag(): void {
  if (!hasFlag()) return;
  dropFlag();
  releaseAccount();
}
