import type { CalendarEvent } from "@/lib/calendar/events";

// Which calendar invite a Simon Says meeting was (0086), so the meeting gets its customer even when
// its notes never name them. Pure. The invite is the event in the starter's own calendar that
// overlaps the meeting most (at least 10 minutes, or half the meeting), and only one the user
// organised or accepted: an outsider's unanswered invite never decides anything. Only its title and its
// guests' names are used, and only in memory for the brief (never stored); a guest's company
// domain makes the customer (customer_for_domain), as at a confirmed start (0050).

const MIN_OVERLAP_MS = 10 * 60_000;

export function inviteFor(meeting: { started_at: string; ended_at: string | null }, events: CalendarEvent[]): CalendarEvent | null {
  const start = Date.parse(meeting.started_at);
  const end = meeting.ended_at ? Date.parse(meeting.ended_at) : start + 60 * 60_000;
  if (!Number.isFinite(start) || !(end > start)) return null;
  let best: { e: CalendarEvent; ms: number } | null = null;
  for (const e of events) {
    const ms = Math.min(end, Date.parse(e.end)) - Math.max(start, Date.parse(e.start));
    if (!(ms > 0)) continue;
    if (ms < Math.min(MIN_OVERLAP_MS, (end - start) / 2)) continue;
    // Only the user's own event or one they accepted (Google's self flags), never an unanswered invite.
    const mine = e.organizerSelf === true || e.attendees.some((a) => a.self === true && a.response === "accepted");
    if (!mine) continue;
    // Only an invite with someone else on it says who the meeting was with.
    if (!e.attendees.some((a) => a.email && a.self !== true && a.response !== "declined")) continue;
    if (!best || ms > best.ms) best = { e, ms };
  }
  return best?.e ?? null;
}

/** "Kalender: Revelo avstämning · gäster: Viktor Ek" (names only, never addresses), for the brief. */
export function inviteHint(e: CalendarEvent, ownEmails: string[]): string {
  const own = new Set(ownEmails.map((x) => x.toLowerCase()));
  const names = e.attendees
    .filter((a) => a.email && !own.has(a.email.toLowerCase()) && a.response !== "declined")
    .map((a) => a.name?.trim())
    .filter((n): n is string => Boolean(n))
    .slice(0, 6);
  const title = e.title.replace(/\s+/g, " ").trim().slice(0, 100);
  return [title && `Kalender: ${title}`, names.length ? `gäster: ${names.join(", ")}` : ""].filter(Boolean).join(" · ").slice(0, 240);
}

/** The invite hints a brief of `tier` may read: only a person's own briefs ('user:'), never shared ones. */
export function hintsForTier(tier: string, hints: Map<string, string>): Map<string, string> {
  return tier.startsWith("user:") ? hints : new Map();
}
