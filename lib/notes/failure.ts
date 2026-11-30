// Why a notes write failed, in words a person can act on. Pure: from the error the Claude call
// (or the write) threw. Only the kind is kept and shown, never the error's own text.

/**
 * - `usage_limit`: the Anthropic account's spend or credit limit is reached (400 "You have reached
 *   your specified API usage limits", "credit balance is too low", billing errors). Nothing
 *   recovers until someone raises the limit; the notes catch up by themselves after that.
 * - `overloaded`: Claude is busy or rate limited (429, 529); usually passes within minutes.
 * - `network`: the call timed out or never reached Claude.
 * - `other`: anything else (the Doc write, an unusable answer, a bug).
 */
export type NotesFailureKind = "usage_limit" | "overloaded" | "network" | "other";

export function classifyNotesError(err: unknown): NotesFailureKind {
  const e = (err ?? {}) as { status?: unknown; message?: unknown; name?: unknown; error?: unknown; code?: unknown };
  const status = typeof e.status === "number" ? e.status : null;
  // The SDK's APIError keeps the API's body in `error` ({ type: "error", error: { type, message } }).
  const body = (e.error ?? {}) as { type?: unknown; message?: unknown; error?: { type?: unknown; message?: unknown } };
  const type = String(body.error?.type ?? body.type ?? "");
  const text = `${String(e.message ?? "")} ${String(body.error?.message ?? body.message ?? "")}`.toLowerCase();

  if (
    type === "billing_error" ||
    /usage limits?|spend(ing)? limit|credit balance|billing|insufficient (credit|funds)/.test(text)
  ) {
    return "usage_limit";
  }
  if (status === 429 || status === 529 || type === "rate_limit_error" || type === "overloaded_error" || /overloaded|rate limit/.test(text)) {
    return "overloaded";
  }
  const name = String(e.name ?? "");
  if (
    /APIConnection|Timeout|AbortError/.test(name) ||
    /timed? ?out|econn|enotfound|etimedout|socket hang up|fetch failed|network/.test(text)
  ) {
    return "network";
  }
  return "other";
}

/** The admin alarm's subject and text for `failed` failed writes in a row (Swedish, plain). */
export function alarmText(kind: NotesFailureKind, failed: number, meeting: { id: string }): { subject: string; text: string } {
  // No meeting content in mail (the title is the notes engine's words): the id finds it.
  const which = "ett pågående möte";
  const id = `\n\nMötets id: ${meeting.id}`;
  switch (kind) {
    case "usage_limit":
      return {
        subject: "Simon Says: anteckningarna är pausade – AI-tjänstens månadsgräns är nådd",
        text:
          `Anteckningarna i ${which} har inte kunnat skrivas ${failed} gånger i rad, eftersom Anthropic-kontots användningsgräns är nådd.\n\n` +
          "Gör så här: höj gränsen (eller fyll på krediten) i Anthropic Console. Transkriptionen och ljudet sparas under tiden, och anteckningarna skrivs ikapp av sig själva när gränsen är höjd." +
          id,
      };
    case "overloaded":
      return {
        subject: `Simon Says: Claude är överbelastat (${failed} misslyckade uppdateringar)`,
        text: `Anteckningarna i ${which} har inte kunnat skrivas ${failed} gånger i rad, eftersom Claude är överbelastat eller begränsar anropen. Det brukar gå över inom några minuter; anteckningarna skrivs ikapp då.${id}`,
      };
    case "network":
      return {
        subject: `Simon Says: Claude svarar inte (${failed} misslyckade uppdateringar)`,
        text: `Anteckningarna i ${which} har inte kunnat skrivas ${failed} gånger i rad, eftersom anropen till Claude tog för lång tid eller inte kom fram. Anteckningarna skrivs ikapp när det fungerar igen.${id}`,
      };
    default:
      return {
        subject: `Simon Says: ${failed} misslyckade uppdateringar i rad`,
        text: `Anteckningarna i ${which} har inte kunnat uppdateras ${failed} gånger i rad. Orsaken är inte en användningsgräns eller överbelastning; felet finns i serverloggen och i mötets händelser (tick_failed).${id}`,
      };
  }
}
