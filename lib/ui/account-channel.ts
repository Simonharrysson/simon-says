// The tabs of one browser keep to one account. Each signed-in tab (the app layout's TrackWrites)
// claims its account id in localStorage; when another tab changes it (someone else signed in) or
// removes it (signed out), every other signed-in tab reloads, so nothing of the old account stays
// in any tab's memory. The change is made only after it really happened:
// - signing in: the first signed-in page of the new account claims it;
// - signing out ("Logga ut", "Byt konto"): the server action sets a short flag cookie naming the
//   account (lib/auth/signed-out-flag.ts) and the page it lands on removes the claim
//   (components/auth/AccountChanged.tsx). A page of that account still loading when the flag is
//   set reloads instead of claiming (the reload finds no session), so it can't swallow the flag.
// The claim and the flag hold a tag of the account id (accountTag), not the id itself.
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

/** A short, stable tag for an account id (cyrb53): what the claim and the flag store. */
export function accountTag(accountId: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < accountId.length; i++) {
    const ch = accountId.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The session-storage mark: this tab already reloaded once for this sign-out flag. */
const RELOADED = "simon-says-account-reloaded";

/** This tab shows `accountId`'s data: claim it, and reload when another tab changes the account. */
export function holdAccount(accountId: string, reload: () => void): () => void {
  const tag = accountTag(accountId);
  const flag = readFlag();
  if (flag === tag) {
    // This account was just signed out: this page was made before that. Reload (no session now,
    // so it lands on a public page that passes the sign-out on) rather than claim it again. Only
    // once per flag, should the same account sign in again before any page took the flag.
    try {
      if (window.sessionStorage.getItem(RELOADED) !== flag) {
        window.sessionStorage.setItem(RELOADED, flag);
        reload();
        return () => undefined;
      }
    } catch {
      // No session storage: claim as usual.
    }
  }
  // Another account's sign-out left its flag here: this account signed in since, it's spent.
  if (flag !== null) dropFlag();
  try {
    if (read() !== tag) window.localStorage.setItem(KEY, tag);
  } catch {
    return () => undefined;
  }
  const check = () => {
    if (read() !== tag) reload();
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

/** The signed-out account's tag in the flag cookie, or null. */
function readFlag(): string | null {
  const c = document.cookie.split("; ").find((c) => c.startsWith(`${SIGNED_OUT_COOKIE}=`));
  const v = c?.slice(SIGNED_OUT_COOKIE.length + 1);
  return v ? decodeURIComponent(v) : null;
}

function dropFlag(): void {
  document.cookie = `${SIGNED_OUT_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

/** A sign-out landed on this page (its flag cookie): drop the flag and release the account. */
export function consumeSignedOutFlag(): void {
  if (readFlag() === null) return;
  dropFlag();
  releaseAccount();
}
