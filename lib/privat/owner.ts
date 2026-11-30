// Is a Privat task the recording user's own? Decided once, when the summary is saved
// (context_tasks.mine, 0080). Only the user's own tasks reach Mina uppgifter, the context's open
// count and the e-mail's "Mina uppgifter"; a task nobody in particular took on ("vi borde…") and a
// task someone else took on stay on the recording's page.
//
// The owner is the user's when it names them (full name or first name, as the summary and the live
// notes write names) or is a word for the user themselves ("jag", "me"). No owner is never mine.

const norm = (s: string) => s.normalize("NFC").toLowerCase().replace(/[.,:;!]+/g, " ").replace(/\s+/g, " ").trim();

/** Words that mean the user who recorded. */
const SELF = new Set(["jag", "mig", "mig själv", "jag själv", "själv", "i", "me", "myself", "user", "användaren"]);

export function isUserOwner(owner: string | null | undefined, userName: string | null | undefined): boolean {
  const o = norm(owner ?? "");
  if (!o) return false;
  if (SELF.has(o)) return true;
  const u = norm(userName ?? "");
  if (!u) return false;
  return o === u || o === u.split(" ")[0];
}

/**
 * The owner text stored with a task: the user's name for "jag"/"me" (so the page never shows
 * "jag"), otherwise as written.
 */
export function storedOwner(owner: string | null | undefined, userName: string | null | undefined): string | null {
  const o = (owner ?? "").trim();
  if (!o) return null;
  if (SELF.has(norm(o))) return userName?.trim() ? userName.trim().slice(0, 100) : null;
  return o;
}
