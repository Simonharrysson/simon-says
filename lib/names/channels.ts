import "server-only";
import { otherAttendees, type CalendarAttendee, type MatchPerson } from "@/lib/calendar/events";
import { orgMemberList } from "@/lib/db/members";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { CallPeople } from "@/lib/voice/channel";
import { samePerson, type ChannelWho } from "@/lib/voice/precedence";

// A video call's sides as people (0097), for the notes tick and the live page (service role only):
//   - the mic side of a session is the user whose browser recorded it (el_sessions.recorded_by),
//     by their name in the org (voice_names, 0081: their person, else their account's name);
//   - the tab side is the calendar event's one other guest, when the event (read at start from
//     whatever calendar: saveCallGuests, meeting_call_guests) has exactly one besides the starter
//     and their name is known. Only for sessions the starter recorded (another member's mic would
//     make the starter one of "the others").
// Null for a room meeting, a Testmöte, or on any failure (the sides are a bonus: never a blocker).

export async function loadCallPeople(meetingId: string): Promise<CallPeople | null> {
  const db = supabaseAdmin();
  const fail = (what: string, message: string) => {
    console.error(`call sides ${meetingId}: ${what}: ${message}`.slice(0, 200));
    return null;
  };
  const { data: meeting, error: me } = await db
    .from("meetings")
    .select("org_id, capture_source, started_by, is_test")
    .eq("id", meetingId)
    .maybeSingle();
  if (me) return fail("meeting", me.message);
  const m = meeting as { org_id: string; capture_source?: string | null; started_by: string | null; is_test?: boolean } | null;
  // A Testmöte's people are fictional (Ruling 38): never a real account's name.
  if (!m || m.capture_source !== "call" || m.is_test) return null;

  const { data: sessions, error: se } = await db.from("el_sessions").select("id, recorded_by").eq("meeting_id", meetingId);
  if (se) return fail("sessions", se.message);
  const recorders = new Map<string, string>();
  for (const s of (sessions ?? []) as { id: string; recorded_by: string | null }[]) if (s.recorded_by) recorders.set(s.id, s.recorded_by);
  const call: CallPeople = { mic: new Map(), tab: new Map() };
  if (!recorders.size) return call;

  const { data: names, error: ne } = await db.rpc("voice_names", { p_meeting_id: meetingId, p_user_ids: [...new Set(recorders.values())] });
  if (ne) return fail("names", ne.message);
  const byUser = new Map<string, ChannelWho>();
  for (const n of (names ?? []) as { user_id: string; name: string | null; person_id: string | null }[]) {
    if (n.name?.trim()) byUser.set(n.user_id, { name: n.name.trim(), personId: n.person_id });
  }
  for (const [session, user] of recorders) {
    const who = byUser.get(user);
    if (who) call.mic.set(session, who);
  }

  const sole = m.started_by ? await soleGuest(meetingId, m.org_id) : null;
  const starter = m.started_by ? byUser.get(m.started_by) : undefined;
  if (sole && !(starter && samePerson(sole, starter))) {
    for (const [session, user] of recorders) if (user === m.started_by) call.tab.set(session, sole);
  }
  return call;
}

/** The calendar event's one other guest with a known name (meeting_call_guests), or null. */
async function soleGuest(meetingId: string, orgId: string): Promise<ChannelWho | null> {
  const db = supabaseAdmin();
  const { data, error } = await db.from("meeting_call_guests").select("others, person_id, name").eq("meeting_id", meetingId).maybeSingle();
  if (error) {
    console.error(`call sides ${meetingId}: guests: ${error.message}`.slice(0, 200));
    return null;
  }
  const row = data as { others: number; person_id: string | null; name: string | null } | null;
  if (!row || row.others !== 1) return null;
  if (row.person_id) {
    // The person's name now (a rename since the start follows).
    const { data: p, error: pe } = await db.from("people").select("id, name").eq("org_id", orgId).eq("id", row.person_id).maybeSingle();
    if (pe) {
      console.error(`call sides ${meetingId}: person: ${pe.message}`.slice(0, 200));
      return null;
    }
    const person = p as { id: string; name: string } | null;
    if (person?.name?.trim()) return { name: person.name.trim(), personId: person.id };
  }
  const name = row.name?.trim();
  return name ? { name, personId: null } : null;
}

/**
 * At the start of a video call (0097): how many others the meeting's calendar event lists, and the
 * one other (person id and name) when there is exactly one, from any org kind's calendar. Server
 * only (meeting_call_guests); best effort: a failure only loses the tab side's name.
 */
export async function saveCallGuests(meetingId: string, orgId: string, starter: { id: string; email: string | null }, attendees: CalendarAttendee[]): Promise<void> {
  try {
    const db = supabaseAdmin();
    const [people, members] = await Promise.all([db.from("people").select("id, name, email, member_user_id").eq("org_id", orgId), orgMemberList(orgId)]);
    if (people.error) throw new Error(people.error.message);
    const memberEmails = new Map(members.filter((x) => x.email).map((x) => [x.userId, x.email]));
    const email = starter.email ?? memberEmails.get(starter.id) ?? null;
    const guests = otherAttendees(attendees, (people.data ?? []) as MatchPerson[], memberEmails, { userId: starter.id, email });
    const { error } = await db.from("meeting_call_guests").upsert({
      meeting_id: meetingId,
      others: Math.min(guests.others, 1000),
      person_id: guests.sole?.personId ?? null,
      name: guests.sole?.name ? guests.sole.name.slice(0, 120) : null,
    });
    if (error) throw new Error(error.message);
  } catch (e) {
    console.warn(`meetings ${meetingId}: call guests not saved: ${(e as Error).message}`.slice(0, 200));
  }
}
