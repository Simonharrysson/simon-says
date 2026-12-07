import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { setGuestAccessAction } from "@/app/(app)/orgs/guest-actions";
import { deleteMeetingAction } from "@/app/(app)/orgs/actions";
import { OrgMeetingView } from "@/components/home/OrgMeetingView";
import { isUuid } from "@/lib/db/ids";
import { loadOrgMeeting } from "@/lib/home/meeting";
import { JUST_ENDED_MS } from "@/lib/meetings/next-meeting";
import { loadSummaryStatus } from "@/lib/meetings/recap";
import { stockholmDay } from "@/lib/home/tasks";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { sharedMeetingIds } from "@/lib/docs/access";
import { docAccessFor, type DocAccess } from "@/lib/docs/access-state";
import { orgMemberList } from "@/lib/db/members";
import { loadDocumentView } from "@/lib/document/load";
import { signalChannels } from "@/lib/realtime/topics";
import { shareLinkState } from "@/lib/share/links";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Fresh } from "@/components/views/Fresh";
import { cookies } from "next/headers";
import { isOpenCookie, TALK_TIME_COOKIE } from "@/lib/ui/disclosure";

/**
 * Can the viewer open this meeting's Doc (lib/docs/access-state.ts)? When not, the page offers "Få
 * åtkomst" (or names who to ask) instead of a link to Google's access-denied page: the org page's
 * cards have no Doc button any more. A failed read keeps the plain link (as before 0030).
 */
async function docAccess(db: SupabaseClient, userId: string, orgId: string, meetingId: string): Promise<{ access: DocAccess; starter: string | null } | null> {
  try {
    const { data } = await db.from("meetings").select("*").eq("id", meetingId).maybeSingle();
    if (!data) return null;
    const m = data as { id: string; started_by: string | null; agenda_doc?: boolean | null; app_created_doc?: boolean | null };
    const access = docAccessFor([m], userId, await sharedMeetingIds(db))[meetingId];
    if (access === "open") return { access, starter: null };
    // Service role (the member list), only after RLS let this viewer read the meeting.
    const starter = (await orgMemberList(orgId).catch(() => [])).find((x) => x.userId === m.started_by)?.email ?? null;
    return { access, starter };
  } catch {
    return null;
  }
}

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("home"))("meeting.metaTitle"), robots: { index: false, follow: false } };
}

/**
 * A meeting's page in the app: where it ends (the live page comes here once the notes are final)
 * and its result from then on (Möten, Mina uppgifter, Senaste mötena). Members who may see it only.
 */
export default async function OrgMeetingPage({ params }: { params: Promise<{ id: string; meetingId: string }> }) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const { id, meetingId } = await params;
  if (!isUuid(id) || !isUuid(meetingId)) notFound();
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(`/login?next=/orgs/${id}/mote/${meetingId}`);
  const page = await loadOrgMeeting(db, user.id, id, meetingId, { and: (await getTranslations("org"))("titleAnd") });
  if (!page) notFound();
  // Still running: the live page.
  if (page.meeting.status === "live" || page.meeting.status === "ending") redirect(`/meetings/${meetingId}`);
  const now = Date.now();
  const ended = page.meeting.endedAt ? now - Date.parse(page.meeting.endedAt) : null;
  const justEnded = page.meeting.status === "done" && ended !== null && ended >= 0 && ended <= JUST_ENDED_MS;
  const summary = page.meeting.status === "done" ? await loadSummaryStatus(db, meetingId) : null;
  const [doc, document, share, talkOpen] = await Promise.all([
    page.docUrl && !page.guest ? docAccess(db, user.id, id, meetingId) : null,
    // The protocol itself; a failed read keeps the page with its decisions list.
    // With the secret topic to listen on for changes (0099_realtime.sql), only after the read passed.
    loadDocumentView(db, user.id, meetingId).then(async (v) => (v ? { ...v, signals: await signalChannels(meetingId, user.id, { live: false }) } : v)).catch((err) => {
      console.error(`meeting page: document: ${(err as Error).message}`.slice(0, 200));
      return null;
    }),
    // "Dela" (0092): only for someone who may share; a failed read hides it.
    page.guest
      ? null
      : shareLinkState(db, user.id, meetingId).then(
          (r) => (r.ok ? { shared: r.shared, url: r.url, canCreate: r.canCreate } : null),
          (err) => {
            console.error(`meeting page: share: ${(err as Error).message}`.slice(0, 200));
            return null;
          },
        ),
    // Taltid: closed by default, open if the viewer left it open.
    cookies().then((c) => isOpenCookie(c.get(TALK_TIME_COOKIE)?.value)),
  ]);
  return (
    <>
      <Fresh renderedAt={renderedAt} />
      <OrgMeetingView
        page={page}
        today={stockholmDay(new Date(now))}
        summary={page.guest ? null : summary}
        justEnded={justEnded}
        setGuestAccess={page.isAdmin ? setGuestAccessAction : undefined}
        deleteMeeting={page.canDelete ? deleteMeetingAction : undefined}
        docAccess={doc && doc.access !== "open" ? { access: doc.access, starter: doc.starter, email: user.email ?? null } : undefined}
        document={document}
        share={share}
        talkOpen={talkOpen}
      />
    </>
  );
}
