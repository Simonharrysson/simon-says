import { voiceIdOn } from "@/lib/voice/jobs";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import type { AgendaFormatOption } from "@/components/live/AgendaStep";
import { AlreadyRecording } from "@/components/live/AlreadyRecording";
import { LiveMeetingController } from "@/components/live/LiveMeetingController";
import { isUuid } from "@/lib/db/ids";
import { startsDocless } from "@/lib/orgs/doc-mode";
import { getOrg, myRole } from "@/lib/db/orgs";
import { getEnv, pickerEnabled } from "@/lib/env";
import { formatLabel, formatName } from "@/lib/formats/standard";
import type { Locale } from "@/lib/i18n/config";
import { listOrgFormats, orgDefaultFormat } from "@/lib/formats/store";
import { goalLabel } from "@/lib/prepare/goals";
import { goalSuggestionsFor } from "@/lib/prepare/goals-load";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { EVENT_ID, foretagEventNow, orgEvent } from "@/lib/calendar/load";
import { orgMemberList } from "@/lib/db/members";
import { customerDomain, ownDomains } from "@/lib/foretag/customers";
import { createContextAction } from "@/app/(app)/privat/actions";
import { suggestedContext } from "@/lib/privat/contexts";
import { listContexts } from "@/lib/privat/contexts-db";
import { isPrivat, privatHref } from "@/lib/privat/space";
import { listTeams } from "@/lib/foretag/teams";
import { hasTree, treeRows } from "@/lib/foretag/tree";
import { parseTemplateParam } from "@/lib/meetings/start-preview";
import { localDate } from "@/lib/docs/create";
import { pickPrep, prepIsForMeeting, slotFor, startGroup, type MeetingPrep } from "@/lib/prep/model";
import { prepById, prepsOn, sharedPrep } from "@/lib/prep/store";

export const dynamic = "force-dynamic";

/** Förbered möte (0096): the agenda the Nästa möte card started from (`?forberedd=`, any day), else today's; RLS either way. */
async function startPreps(db: Awaited<ReturnType<typeof createSupabaseServerClient>>, orgId: string, forberedd: string | undefined, eventId: string | null): Promise<MeetingPrep[]> {
  const today = localDate(new Date());
  // Only the meeting being started: its calendar event's agenda, or today's (the start checks the same).
  const asked = forberedd && isUuid(forberedd) ? await prepById(db, orgId, forberedd) : null;
  if (asked && !asked.used_at && prepIsForMeeting(asked, { calendarEventId: eventId, today })) return [asked];
  const [day, ev] = await Promise.all([prepsOn(db, orgId, today), eventId ? sharedPrep(db, orgId, slotFor({ eventId, date: today })) : Promise.resolve(null)]);
  return ev && !day.some((p) => p.id === ev.id) ? [ev, ...day] : day;
}
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("common"))("metaNewMeeting"), robots: { index: false, follow: false } };
}

/**
 * Start a meeting: the consent step of the live page. Start asks for the mic, then creates the
 * Doc and the meeting (POST /api/meetings) and continues on /meetings/<id> without reloading.
 * If the förening already has a running meeting, its starter goes there; any other member who may
 * see it is offered to follow along ("Mötet spelas redan in av X – följ med").
 */
/** Styrelseprotokoll is chosen in Mötesformat's "Byt format" (todo #15), so it is offered here only as the default or a saved version. */
const STANDARD_KINDS = ["veckomote", "arsmote", "enkel", "tom"] as const;

/**
 * The start screen's format choices: the förening's default first, the other standard formats,
 * then its custom versions (learned, or a Styrelseprotokoll with the stadgar's items: R3-I2).
 */
function startFormats(
  def: Awaited<ReturnType<typeof orgDefaultFormat>>,
  rows: Awaited<ReturnType<typeof listOrgFormats>>,
  locale: Locale,
): AgendaFormatOption[] {
  const defRow = rows.find((r) => r.id === def.id);
  const defName = defRow?.custom ? formatLabel(defRow, locale) : formatName(def.profile.kind, locale);
  const out: AgendaFormatOption[] = [{ id: def.id, kind: def.profile.kind, name: defName, isDefault: true }];
  for (const kind of STANDARD_KINDS) {
    // A custom default (e.g. Styrelseprotokoll with stadgar) still leaves the bare standard choosable.
    if (kind !== def.profile.kind || defRow?.custom) out.push({ id: null, kind, name: formatName(kind, locale), isDefault: false });
  }
  for (const r of rows) {
    if (r.custom && r.id !== def.id) out.push({ id: r.id, kind: r.kind, name: formatLabel(r, locale), isDefault: false });
  }
  return out;
}

export default async function NewMeetingPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<{ sammanhang?: string; event?: string; mall?: string; forberedd?: string }>;
}) {
  const { orgId } = await params;
  const { sammanhang, event, mall, forberedd } = await searchParams;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(`/login?next=/meetings/ny/${isUuid(orgId) ? orgId : ""}`);
  if (!isUuid(orgId)) notFound();
  const org = await getOrg(db, orgId);
  const role = org ? await myRole(db, orgId) : null;
  if (!org || role === null) notFound();

  // A Företag runs several meetings at once (0050): only the user's own running meeting sends them there.
  // Read as the user (RLS): a meeting they may not see (a Privat möte they are not in) is not
  // offered here; the start then refuses with the förening's plain "a meeting is running".
  const busy = db.from("meetings").select("id, started_by, started_at").eq("org_id", orgId).in("status", ["live", "ending"]);
  const { data: active, error } = await (org.kind === "foretag" ? busy.eq("started_by", user.id) : busy).limit(1);
  if (error) throw new Error(`new meeting page: ${error.message}`);
  const running = active?.[0];
  if (running && running.started_by === user.id) redirect(`/meetings/${running.id}`);
  // Someone else records it: "Mötet spelas redan in av X – följ med", never a second recording.
  if (running) {
    const starter = running.started_by
      ? ((await db.from("people").select("name").eq("org_id", orgId).eq("member_user_id", running.started_by).limit(1)).data?.[0] as { name: string } | undefined)
      : undefined;
    return (
      <main id="innehall">
        <AlreadyRecording orgName={org.name} orgHref={`/orgs/${orgId}`} meetingHref={`/meetings/${running.id}`} starterName={starter?.name ?? null} startedAt={running.started_at} />
      </main>
    );
  }

  // Privat (0045): pick a context instead of an agenda; no Doc unless asked for.
  if (isPrivat(org)) {
    const contexts = await listContexts(db, orgId);
    const from = contexts.find((c) => c.id === sammanhang);
    const tp = await getTranslations("privat");
    return (
      <main id="innehall">
        <LiveMeetingController
          voiceId={voiceIdOn()}
          orgId={org.id}
          orgName={from?.name ?? tp("home.title")}
          orgHref={from ? privatHref(from.id) : privatHref()}
          shareTranscript={false}
          meeting={null}
          privat={{
            contexts: contexts.map(({ id, name }) => ({ id, name })),
            initialContextId: from?.id ?? suggestedContext(contexts)?.id ?? null,
            createContext: createContextAction,
            summaryHref: null,
            backLabel: from ? tp("live.back", { name: from.name }) : tp("live.backHome"),
          }}
        />
      </main>
    );
  }

  // Företag (0050): "Möte för" (the starter's own group preselected) and Privat möte; always a new
  // Doc, in the template picked on the Nästa möte card (`?mall=`), else Enkel.
  if (org.kind === "foretag") {
    const template = parseTemplateParam(mall);
    const [groups, mine, event, members, people, rows, preps] = await Promise.all([
      listTeams(db, orgId),
      db.from("people").select("group_id").eq("org_id", orgId).eq("member_user_id", user.id).not("group_id", "is", null).limit(1),
      foretagEventNow(user.id),
      orgMemberList(orgId),
      db.from("people").select("name, member_user_id").eq("org_id", orgId),
      template && "formatProfileId" in template ? listOrgFormats(db, orgId) : Promise.resolve([]),
      // Förbered möte (0096): the card's agenda (`?forberedd=`), else today's, as this starter sees it.
      startPreps(db, orgId, forberedd, null),
    ]);
    const prep = pickPrep(preps, { date: localDate(new Date()) }) ?? (preps.length === 1 ? preps[0] : null);
    // Only a format of this company (the start re-checks it, lib/meetings/start.ts).
    const initialFormat =
      template && "formatProfileId" in template
        ? rows.some((r) => r.id === template.formatProfileId)
          ? { formatProfileId: template.formatProfileId, formatKind: null }
          : null
        : template
          ? { formatProfileId: null, formatKind: template.formatKind }
          : null;
    // The event happening now in the starter's own calendar, offered, never attached by itself:
    // colleagues on its guest list (accepted ones pre-ticked) and, for the customer, its outside domain.
    const names = new Map(((people.data ?? []) as { name: string; member_user_id: string | null }[]).flatMap((p) => (p.member_user_id ? [[p.member_user_id, p.name] as const] : [])));
    const byEmail = new Map(members.map((m) => [m.email.toLowerCase(), m.userId]));
    const offered = event
      ? {
          id: event.id,
          title: event.title,
          colleagues: event.guests.flatMap((g) => {
            const id = byEmail.get(g.email.toLowerCase());
            return id && id !== user.id
              ? [{ userId: id, name: names.get(id) ?? g.name ?? g.email, accepted: g.response === "accepted", declined: g.response === "declined" }]
              : [];
          }),
          customerDomain: customerDomain(event.guests.map((g) => g.email), ownDomains(members.map((m) => m.email))),
        }
      : null;
    return (
      <main id="innehall">
        <LiveMeetingController
          voiceId={voiceIdOn()}
          orgId={org.id}
          orgName={org.name}
          orgHref={`/orgs/${org.id}`}
          shareTranscript={org.share_transcript}
          meeting={null}
          initialFormat={initialFormat}
          prepared={prep && prep.items.length ? { id: prep.id, labels: prep.items.map((i) => i.label) } : null}
          foretag={{
            groups: treeRows(groups).map(({ group, depth }) => ({ id: group.id, name: group.name, depth })),
            // A whole-org agenda prepared for this meeting: the whole company, so it shows (0096).
            initialGroupId: startGroup(((mine.data ?? [])[0] as { group_id: string } | undefined)?.group_id ?? null, prep),
            event: offered,
          }}
        />
      </main>
    );
  }

  // "Starta" on a calendar event (todo #14): its title for the consent step, read with the
  // starter's own grant (the start reads it again; nothing is taken from the URL but the id).
  // A förening with groups (0054): "Möte för" (the starter's own group preselected) and Privat möte.
  const [def, rows, goals, picked, tree, preps] = await Promise.all([
    orgDefaultFormat(db, orgId),
    listOrgFormats(db, orgId),
    // Ticked goals go into the meeting (shared): the whole org's set only (0082).
    goalSuggestionsFor(db, orgId, null),
    event ? orgEvent(user.id, org, event) : Promise.resolve(null),
    hasTree(org)
      ? Promise.all([
          listTeams(db, orgId),
          db.from("people").select("group_id").eq("org_id", orgId).eq("member_user_id", user.id).not("group_id", "is", null).limit(1),
        ])
      : Promise.resolve(null),
    // Förbered möte (0096): the agenda the Nästa möte card started from (`?forberedd=`, any day),
    // else today's this starter can see (RLS either way).
    startPreps(db, orgId, forberedd, event && EVENT_ID.test(event) ? event : null),
  ]);
  // The one rule the Nästa möte card follows too: the event's own agenda, else the day's.
  const prep = pickPrep(preps, { eventId: event && picked ? picked.id : null, date: localDate(new Date()) }) ?? (preps.length === 1 && forberedd ? preps[0] : null);
  const groupRows = tree ? treeRows(tree[0]) : [];
  const formats = startFormats(def, rows, await getLocale());
  // The template picked on the Nästa möte card: preselected only when this förening offers it
  // (the start re-checks any format it is sent, lib/meetings/start.ts).
  const template = parseTemplateParam(mall);
  const initialFormat =
    template && "formatProfileId" in template
      ? formats.some((f) => f.id === template.formatProfileId)
        ? { formatProfileId: template.formatProfileId, formatKind: null }
        : null
      : template && formats.some((f) => f.kind === template.formatKind)
        ? { formatProfileId: null, formatKind: template.formatKind }
        : null;

  return (
    <main id="innehall">
      <LiveMeetingController
          voiceId={voiceIdOn()}
        orgId={org.id}
        orgName={org.name}
        orgHref={`/orgs/${org.id}`}
        shareTranscript={org.share_transcript}
        meeting={null}
        docless={startsDocless(org)}
        prepared={prep && prep.items.length ? { id: prep.id, labels: prep.items.map((i) => i.label) } : null}
        // "Skriv inte i protokollet": any member, for this meeting; on by default for a non-admin.
        protocol={startsDocless(org) ? undefined : { isAdmin: role === "admin" }}
        formats={formats}
        initialFormat={initialFormat}
        pickerEnabled={pickerEnabled(getEnv())}
        goals={goals.map((g) => ({ id: g.goalId, label: goalLabel(g.title), reason: g.reason }))}
        calendarEvent={picked ? { id: picked.id, title: picked.title } : null}
        groups={
          tree && groupRows.length
            ? {
                groups: groupRows.map(({ group, depth }) => ({ id: group.id, name: group.name, depth })),
                // A whole-org agenda prepared for this meeting: the whole förening, so it shows (0096).
                initialGroupId: startGroup(((tree[1].data ?? [])[0] as { group_id: string } | undefined)?.group_id ?? null, prep),
              }
            : undefined
        }
      />
    </main>
  );
}
