import "server-only";
import { userCalendarApi } from "@/lib/calendar/load";
import { customerForDomain } from "@/lib/db/foretag";
import { orgMemberList } from "@/lib/db/members";
import { customerDomain, customerName, ownDomains } from "@/lib/foretag/customers";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { inviteFor, inviteHint } from "./calendar-pick";

// Before a rebuild (0086): the viewer's own recent Simon Says meetings that have no customer are
// matched to the invite in THEIR calendar (calendar-pick.ts). A guest's company domain gives the
// customer (customer_for_domain, stored on the meeting, as at a confirmed start). The invite's title
// and guests' names come from one person's calendar, so they go to the brief as a hint ONLY when
// the briefs are that person's own ('user:' tier), in memory only; shared briefs get the customer
// link alone. Never a Privat möte or a Testmöte.
// Best effort: any failure leaves the meetings as they are.

const DAYS = 30;

export async function calendarHints(orgId: string, userId: string, customersOn: boolean, withHints: boolean, now = new Date()): Promise<{ hints: Map<string, string>; linked: number }> {
  let linked = 0;
  const hints = new Map<string, string>();
  try {
    const db = supabaseAdmin();
    const { data } = await db
      .from("meetings")
      .select("id, started_at, ended_at")
      .eq("org_id", orgId)
      .eq("started_by", userId)
      .eq("status", "done")
      .eq("is_test", false)
      .eq("private", false)
      .is("context_id", null)
      .gte("started_at", new Date(now.getTime() - DAYS * 86_400_000).toISOString())
      .order("started_at")
      .limit(20);
    const meetings = (data ?? []) as { id: string; started_at: string; ended_at: string | null }[];
    if (!meetings.length) return { hints, linked };
    const api = await userCalendarApi(userId, 4000);
    const from = new Date(Date.parse(meetings[0].started_at) - 3600_000);
    const to = new Date(Date.parse(meetings.at(-1)!.ended_at ?? meetings.at(-1)!.started_at) + 3600_000);
    const [events, members] = await Promise.all([api.listEvents("primary", from, to, 250), orgMemberList(orgId)]);
    const own = members.map((m) => m.email).filter((e): e is string => Boolean(e));
    for (const m of meetings) {
      const e = inviteFor(m, events);
      if (!e) continue;
      if (withHints) hints.set(m.id, inviteHint(e, own));
      const domain = customersOn ? customerDomain(e.attendees.map((a) => a.email ?? ""), ownDomains(own)) : null;
      const id = domain ? await customerForDomain(orgId, domain, customerName(domain)) : null;
      if (id) {
        const { data: upd } = await db.from("meetings").update({ context_id: id }).eq("id", m.id).is("context_id", null).select("id");
        linked += upd?.length ?? 0;
      }
    }
  } catch (err) {
    console.warn(`customers: calendar hints: ${(err as Error).message}`.slice(0, 200));
  }
  return { hints, linked };
}
