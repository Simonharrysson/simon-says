import { NextResponse, type NextRequest } from "next/server";
import { stockholmDateTime } from "@/lib/calendar/events";
import { EVENT_ID, orgEvent } from "@/lib/calendar/load";
import { isUuid } from "@/lib/db/ids";
import { memberOrg } from "@/lib/db/orgs";
import { localDate } from "@/lib/docs/create";
import { apiT } from "@/lib/i18n/api";
import { normalizeItems, slotFor } from "@/lib/prep/model";
import { savePrep } from "@/lib/prep/store";
import { validDate } from "@/lib/prepare/draft";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });
const TIME = /^[0-2][0-9]:[0-5][0-9]$/;

/**
 * Förbered möte, in the app (0096): save the prepared agenda of an upcoming meeting (the editor's
 * autosave). Body `{ date, eventId?, time?, items }`: a calendar event's agenda (its day, time and
 * title are read from the förening's calendar once, with the caller's own grant, never taken from
 * the request) or a date's. Written with the caller's client: RLS lets only someone who may start
 * a meeting here write, and never a prep a meeting already started from. Nothing goes to Google.
 * Returns `{ id, updatedAt }`.
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const t = apiT(request);
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  const access = await memberOrg(db, id, user.id);
  if (!access || access.org.kind === "privat") return fail("not_found", 404, t("api.orgNotFound"));
  const { org } = access;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const items = normalizeItems(body?.items);
  const date = typeof body?.date === "string" ? body.date : "";
  const eventId = body?.eventId === undefined || body?.eventId === null ? null : body.eventId;
  const time = body?.time === undefined ? undefined : body.time === null || body.time === "" ? null : body.time;
  if (!items || !validDate(date) || (eventId !== null && (typeof eventId !== "string" || !EVENT_ID.test(eventId))) || (time !== undefined && time !== null && (typeof time !== "string" || !TIME.test(time)))) {
    return fail("bad_request", 400, t("api.prepBad"));
  }
  if (date < localDate(new Date())) return fail("past_date", 400, t("api.prepPast"));

  const res = await savePrep(db, id, slotFor({ eventId, date }), {
    items,
    // A calendar event's time is the calendar's; a date's is the preparer's.
    ...(eventId ? {} : { time: (time as string | null | undefined) ?? undefined }),
    created: async () => {
      if (!eventId) return { date, time: (time as string | null | undefined) ?? null, title: null };
      const ev = await orgEvent(user.id, org, eventId);
      if (!ev) return null;
      const at = stockholmDateTime(ev.start);
      return { date: at.date, time: at.time, title: ev.title?.trim().slice(0, 300) || null };
    },
  });
  if (res.ok) return NextResponse.json({ id: res.prep.id, updatedAt: res.prep.updated_at }, { headers: noStore });
  if (res.error === "forbidden") return fail("forbidden", 403, t("api.prepForbidden"));
  if (res.error === "used") return fail("used", 409, t("api.prepUsed"));
  // Someone prepared this meeting for an audience the caller isn't in: said plainly, never retried.
  if (res.error === "hidden") return fail("hidden", 403, t("api.prepHidden"));
  if (res.error === "gone") return fail("event_gone", 404, t("api.prepEventGone"));
  return fail("save_failed", 500, t("api.prepSaveFailed"));
}
