import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { PrepEditor } from "@/components/views/PrepEditor";
import { stockholmDateTime } from "@/lib/calendar/events";
import { orgEvent } from "@/lib/calendar/load";
import { isUuid } from "@/lib/db/ids";
import { memberOrg } from "@/lib/db/orgs";
import { orgDefaultFormat } from "@/lib/formats/store";
import { hasTree } from "@/lib/foretag/tree";
import { initialItems, slotFor } from "@/lib/prep/model";
import { carriedPreview, sharedPrep } from "@/lib/prep/store";
import { validDate } from "@/lib/prepare/draft";
import { proposedWhen } from "@/lib/prepare/when";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { localDate } from "@/lib/docs/create";
import { Fresh } from "@/components/views/Fresh";

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("common"))("metaPrepare"), robots: { index: false, follow: false } };
}

/**
 * Förbered möte, in the app (0096): the agenda of an upcoming meeting, edited here and saved by
 * itself. `?event=<id>`: a calendar event's meeting (its day, time and title read again from the
 * förening's calendar with the member's own grant, never taken from the URL); `?datum=`: a day's;
 * neither: the proposed next meeting (same weekday as the last one). Anyone who may start a
 * meeting here may prepare it (RLS on meeting_preps decides on save). Nothing goes to Google.
 */
export default async function PreparePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ datum?: string; event?: string }> }) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const { id } = await params;
  const { datum, event } = await searchParams;
  if (!isUuid(id)) notFound();
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(`/login?next=/orgs/${id}/forbered`);
  const access = await memberOrg(db, id, user.id);
  if (!access) notFound();
  const { org } = access;
  if (org.kind === "privat") redirect("/privat");

  // RLS: this förening's meetings only. The last real one sets the proposed weekday and time.
  const { data: last } = await db
    .from("meetings")
    .select("started_at")
    .eq("org_id", id)
    .eq("is_test", false)
    .in("status", ["done", "abandoned"])
    .order("started_at", { ascending: false })
    .limit(1);
  const when = proposedWhen(new Date(), (last?.[0]?.started_at as string | undefined) ?? null);
  // Right after a meeting today ("Förbered nästa möte" on the just-ended card): next week's.
  const lastDay = last?.[0]?.started_at ? localDate(new Date(last[0].started_at as string)) : null;
  const proposed = lastDay === when.today && when.date === when.today ? addDays(when.today, 7) : when.date;
  let date = datum && validDate(datum) && datum >= when.today ? datum : proposed;
  let time: string | null = datum ? null : when.time || null;
  let eventId: string | null = null;
  let eventTitle: string | null = null;
  const picked = event ? await orgEvent(user.id, org, event) : null;
  if (picked) {
    const at = stockholmDateTime(picked.start);
    if (at.date >= when.today) {
      date = at.date;
      time = at.time;
      eventId = picked.id;
      eventTitle = picked.title?.trim() || null;
    }
  }

  const def = await orgDefaultFormat(db, id);
  const [prep, carried] = await Promise.all([
    sharedPrep(db, id, slotFor({ eventId, date })),
    // The start's own carry rule, for the meeting this agenda is for: the whole org's (no group is
    // chosen until the start), so a group meeting may carry its group's tasks instead (said in the editor).
    carriedPreview(id, date, { tree: hasTree(org), company: org.kind === "foretag", groupId: null, private: false, profile: def.profile, viewer: { id: user.id, db } }),
  ]);

  return (
    <>
      <Fresh renderedAt={renderedAt} />
      <PrepEditor
        orgId={org.id}
        orgName={org.name}
        date={date}
        time={eventId ? time : (prep?.meeting_time ?? time)}
        eventId={eventId}
        eventTitle={eventTitle ?? prep?.title ?? null}
        items={prep ? prep.items : initialItems(def.profile)}
        carried={carried}
        carryScoped={hasTree(org) || org.kind === "foretag"}
        startHref={date === when.today ? `/meetings/ny/${org.id}${eventId ? `?event=${encodeURIComponent(eventId)}` : ""}` : null}
      />
    </>
  );
}
