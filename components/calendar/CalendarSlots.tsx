import { requestCalendarAccess, saveOrgCalendarResult } from "@/app/(app)/calendar-actions";
import { isNow, matchAttendees, orgCalendarChoices, stockholmDateTime, type CalendarEvent, type MatchPerson } from "@/lib/calendar/events";
import { myCalendars, orgUpcoming, safeCalendarConnected, type OrgCalendar, type UpcomingState } from "@/lib/calendar/load";
import { OrgCalendarForm } from "./OrgCalendarForm";
import { NextMeetingHero, type NextMeetingHeroProps, type StartCalendar } from "@/components/views/NextMeetingHero";
import { nextMeetingState, type HeroInput } from "@/lib/meetings/next-meeting";

// Server components that read Google (todo #14). The förening page renders them inside <Suspense>,
// so a slow Google never holds up the page: they stream in when ready (or show nothing).

/** Who the card may say is expected: the förening's people, and member user id → e-mail. */
export interface GuestMatch {
  people: MatchPerson[];
  memberEmails: Map<string, string>;
}

/** An event's invited people of the förening (not declined), by name, in the people list's order. */
function expectedNames(e: CalendarEvent, match: GuestMatch | undefined): string[] | undefined {
  if (!match) return undefined;
  const ids = new Set(matchAttendees(e.attendees ?? [], match.people, match.memberEmails).expected);
  const names = match.people.filter((p) => ids.has(p.id)).map((p) => p.name);
  return names.length ? names : undefined;
}

/** The Nästa möte card's calendar part from an upcoming state. Undefined: no calendar chosen. */
export function startCalendar(upcoming: UpcomingState, now = new Date(), match?: GuestMatch): StartCalendar | undefined {
  if (upcoming.state === "none") return undefined;
  if (upcoming.state === "disconnected") return { state: "disconnected", connect: requestCalendarAccess };
  if (upcoming.state === "unavailable") return { state: "unavailable" };
  return {
    state: "ok",
    events: upcoming.events.map((e) => {
      const expected = expectedNames(e, match);
      return { id: e.id, title: e.title, ...stockholmDateTime(e.start), now: isNow(e, now), ...(expected ? { expected } : {}) };
    }),
  };
}

/** Inställningar → Mötenas kalender (admins): their own shared calendars to choose from. */
export async function OrgCalendarSlot({ orgId, userId, org }: { orgId: string; userId: string; org: OrgCalendar }) {
  const connected = await safeCalendarConnected(userId);
  const calendars = connected ? await myCalendars(userId) : null;
  return (
    <OrgCalendarForm
      orgId={orgId}
      connected={connected}
      calendars={calendars ? orgCalendarChoices(calendars).map((c) => ({ id: c.id, name: c.name })) : null}
      current={{ id: org.calendar_id ?? null, name: org.calendar_name ?? null, filter: org.calendar_filter ?? null }}
      save={saveOrgCalendarResult}
      connect={requestCalendarAccess}
    />
  );
}

/**
 * The Nästa möte card once the förening's calendar has answered (todo #14): its next event can be
 * the next meeting. The page renders it in a Suspense whose fallback is the same card with the
 * calendar line still loading, so the card keeps its place and size.
 */
export async function HeroCalendarSlot({
  org,
  userId,
  input,
  hero,
  match,
}: {
  org: OrgCalendar;
  userId: string;
  input: HeroInput;
  hero: Omit<NextMeetingHeroProps, "state" | "calendar">;
  /** To name who is expected (invited people of the förening); absent: no names. */
  match?: GuestMatch;
}) {
  const calendar = startCalendar(await orgUpcoming(userId, org), new Date(), match) ?? { state: "unavailable" as const };
  const events = calendar.state === "ok" ? calendar.events : [];
  const state = nextMeetingState({ ...input, events });
  // The card's own event is its headline; the next few after it can be prepared from the list.
  const own = state.kind === "prepared" || state.kind === "unprepared" ? state.event?.id : undefined;
  const later = events.filter((e) => e.id !== own && e.date >= input.today).slice(0, 3);
  return <NextMeetingHero {...hero} state={state} calendar={calendar} later={later} />;
}
