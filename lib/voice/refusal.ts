// Konto → "Din röst": what the page makes of the server's answer to an enrolment or a "Testa".
// Pure (no React, no fetch), so every refusal has a test (lib/voice/refusal.test.ts).
//
// The consent case (2026-12-07): a deploy changed the consent text while a page with the old one
// was open (a long-lived tab, the Mac app). The server refused the old version and the page said
// "try a quieter room", so the reading was lost. Now the server answers with the current version
// and its text (lib/voice/consent-text.ts); the page shows that text, asks for a new tick, and sends
// the same recording again. The version sent then is the server's, never the one compiled into
// the page: the art. 9 consent is to the exact text shown.

/** The consent the server holds now: its version, and its text in the person's language. */
export type ServerConsent = { version: string; title: string; text: string };

/** Why an enrolment did not go through, as the page shows it. */
export type EnrolFailure = "short" | "rate" | "off" | "failed" | "offline" | "bad_audio" | "signed_out";

export type EnrolOutcome = { kind: "ok" } | { kind: "consent"; consent: ServerConsent } | { kind: "failed"; failure: EnrolFailure };

/** The new consent from a refusal's body, or null when it is not a complete one. */
export function serverConsent(body: unknown): ServerConsent | null {
  const c = (body as { consent?: unknown } | null)?.consent as Partial<ServerConsent> | undefined;
  if (!c || typeof c !== "object") return null;
  const { version, title, text } = c;
  if (typeof version !== "string" || !version || typeof title !== "string" || !title || typeof text !== "string" || !text) return null;
  return { version, title, text };
}

/**
 * /api/voice/enrol's answer (`status`, and its JSON body or null) as the page's next step.
 * `null` status: the request never reached the server (offline).
 */
export function enrolOutcome(status: number | null, body: unknown): EnrolOutcome {
  if (status === null) return { kind: "failed", failure: "offline" };
  const b = (body ?? {}) as { ok?: unknown; error?: unknown };
  if (status >= 200 && status < 300 && b.ok === true) return { kind: "ok" };
  if (status === 401) return { kind: "failed", failure: "signed_out" };
  switch (b.error) {
    case "consent": {
      const consent = serverConsent(body);
      // A refusal without the text to agree to can't be agreed to here: reloading gets it.
      return consent ? { kind: "consent", consent } : { kind: "failed", failure: "failed" };
    }
    case "short":
    case "rate":
    case "off":
    case "bad_audio":
      return { kind: "failed", failure: b.error };
    default:
      return { kind: "failed", failure: "failed" };
  }
}

/** Why a "Testa" did not give an answer, as the page shows it. */
export type TestFailure = "rate" | "failed" | "off" | "no_voice" | "bad_audio" | "offline" | "signed_out";

/** /api/voice/test's refusal as the page's message (`null` status: offline). */
export function testFailure(status: number | null, body: unknown): TestFailure {
  if (status === null) return "offline";
  if (status === 401) return "signed_out";
  const e = (body as { error?: unknown } | null)?.error;
  return e === "rate" || e === "off" || e === "no_voice" || e === "bad_audio" ? e : "failed";
}

/**
 * The consent text split around its one `<link>…</link>` (to "Trygghet"), so the page renders a
 * real link without ever setting HTML. No link (or a broken one): all of it is `before`.
 */
export function splitConsentLink(text: string): { before: string; link: string | null; after: string } {
  const m = /<link>([\s\S]*?)<\/link>/.exec(text);
  if (!m) return { before: text.replace(/<\/?link>/g, ""), link: null, after: "" };
  return { before: text.slice(0, m.index), link: m[1], after: text.slice(m.index + m[0].length).replace(/<\/?link>/g, "") };
}

/**
 * Where a reading waits after a lost connection. Sent with the version built into the page, the
 * page's own view (its text, its tickbox, "Skicka igen"). Sent with a newer version the server
 * gave (a changed consent), the changed text stays on screen: never the page's older text.
 */
export function offlineView(sentVersion: string, builtVersion: string): "failed" | "reconsent" {
  return sentVersion === builtVersion ? "failed" : "reconsent";
}

/**
 * "Skicka igen" in the page's own view: only with its box ticked, and only for the version that
 * box stands for. Unticked, nothing is sent; a reading agreed to another text is never sent from here.
 */
export function mayResend(ticked: boolean, sentVersion: string, builtVersion: string): boolean {
  return ticked && sentVersion === builtVersion;
}
