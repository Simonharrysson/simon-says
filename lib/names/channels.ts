import "server-only";
import { parseMeetingEvent } from "@/lib/calendar/events";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { CallPeople } from "@/lib/voice/channel";
import { samePerson, type ChannelWho } from "@/lib/voice/precedence";

// A video call's sides as people (0097), for the notes tick and the live page (service role only):
//   - the mic side of a session is the user whose browser recorded it (el_sessions.recorded_by),
//     by their name in the org (voice_names, 0081: their person, else their account's name);
//   - the tab side is the calendar event's one other guest, when the event (stored at start) has
//     exactly one besides the starter and their name is known: a person in the people list, or the
//     one outside guest kept server-side (meeting_calendar_guests). Only for sessions the starter
//     recorded (another member's mic would make the starter one of "the others").
// Null for a room meeting, a Testmöte, or on any failure (the sides are a bonus: never a blocker).

export async function loadCallPeople(meetingId: string): Promise<CallPeople | null> {
  const db = supabaseAdmin();
  const fail = (what: string, message: string) => {
    console.error(`call sides ${meetingId}: ${what}: ${message}`.slice(0, 200));
    return null;
  };
  const { data: meeting, error: me } = await db
    .from("meetings")
    .select("org_id, capture_source, started_by, is_test, calendar_event")
    .eq("id", meetingId)
    .maybeSingle();
  if (me) return fail("meeting", me.message);
  const m = meeting as { org_id: string; capture_source?: string | null; started_by: string | null; is_test?: boolean; calendar_event?: unknown } | null;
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

  const sole = m.started_by ? await soleGuest(meetingId, m.org_id, m.calendar_event) : null;
  const starter = m.started_by ? byUser.get(m.started_by) : undefined;
  if (sole && !(starter && samePerson(sole, starter))) {
    for (const [session, user] of recorders) if (user === m.started_by) call.tab.set(session, sole);
  }
  return call;
}

/** The calendar event's one other guest with a known name, or null. */
async function soleGuest(meetingId: string, orgId: string, raw: unknown): Promise<ChannelWho | null> {
  const event = parseMeetingEvent(raw);
  if (event?.others !== 1) return null;
  const db = supabaseAdmin();
  if (event.sole) {
    const { data, error } = await db.from("people").select("id, name").eq("org_id", orgId).eq("id", event.sole).maybeSingle();
    if (error) {
      console.error(`call sides ${meetingId}: person: ${error.message}`.slice(0, 200));
      return null;
    }
    const p = data as { id: string; name: string } | null;
    return p?.name?.trim() ? { name: p.name.trim(), personId: p.id } : null;
  }
  // The one other is outside the people list: their calendar name, kept server-side (0067).
  const { data, error } = await db.from("meeting_calendar_guests").select("name, response").eq("meeting_id", meetingId).limit(3);
  if (error) {
    console.error(`call sides ${meetingId}: guests: ${error.message}`.slice(0, 200));
    return null;
  }
  const guests = ((data ?? []) as { name: string | null; response: string | null }[]).filter((g) => g.response !== "declined");
  if (guests.length !== 1) return null;
  const name = guests[0].name?.trim();
  return name ? { name, personId: null } : null;
}
