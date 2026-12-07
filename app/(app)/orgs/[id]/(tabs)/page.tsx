import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { FormatCard } from "@/components/views/FormatCard";
import { TemplatesSettings, type TemplateItem } from "@/components/settings/TemplatesSettings";
import { NextMeetingHero, type NextMeetingHeroProps } from "@/components/views/NextMeetingHero";
import { docModeOf, startsDocless } from "@/lib/orgs/doc-mode";
import { isMeetingLanguage } from "@/lib/elevenlabs/language";
import { MeetingLanguageSetting } from "@/components/settings/MeetingLanguageSetting";
import { MeetingMoreMenu } from "@/components/views/MeetingMoreMenu";
import { nextMeetingState, type HeroInput } from "@/lib/meetings/next-meeting";
import { loadSummaryStatus } from "@/lib/meetings/recap";
import { stockholmDay } from "@/lib/home/tasks";
import { SummarySettingsForm } from "@/components/views/SummarySettingsForm";
import { summaryOptions } from "@/lib/summaries/recipients";
import { OrgDetailView, type OrgTab } from "@/components/views/OrgDetailView";
import { OldMinutesImport } from "@/components/views/OldMinutesImport";
import { BoardFromWebsite } from "@/components/settings/BoardFromWebsite";
import { historySummary } from "@/lib/history/store";
import { currentJobId, jobView } from "@/lib/history/jobs";
import { isOpen, type JobView } from "@/lib/history/progress";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { isOpenCookie, MORE_FEATURES_COOKIE } from "@/lib/ui/disclosure";
import { isUuid } from "@/lib/db/ids";
import { appCreatedFlags, sharedMeetingIds } from "@/lib/docs/access";
import { docAccessFor } from "@/lib/docs/access-state";
import { orgMemberList, type OrgMember } from "@/lib/db/members";
import { accountPersonName, asMember, getOrg, listMeetings, listPeople, memberRole } from "@/lib/db/orgs";
import { formatLabel, formatName } from "@/lib/formats/standard";
import { parseProfile, type FormatProfile } from "@/lib/formats/schema";
import { cardShowsTemplates, initialTemplate, lastTemplateMeeting, startTemplates, type StartTemplate } from "@/lib/meetings/start-preview";
import { canonical, listOrgFormats, orgDefaultFormat } from "@/lib/formats/store";
import { summaryWordsOf, templateSummaries } from "@/lib/templates/naming";
import { listTemplates } from "@/lib/templates/store";
import { getEnv, pickerEnabled } from "@/lib/env";
import { hasImportAccess } from "@/lib/google/client";
import { appOrigin } from "@/lib/origin";
import { canRunTestMeeting } from "@/lib/testmeeting/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { orgNotice } from "@/lib/ui/messages";
import { docUrl } from "@/lib/ui/meetings";
import { localDate } from "@/lib/docs/create";
import { upcomingPreps } from "@/lib/prep/store";
import { KomIgangCard } from "@/components/onboarding/KomIgangCard";
import { cookies } from "next/headers";
import { VOICE_HINT_COOKIE } from "@/lib/voice/consent";
import { WelcomeCard } from "@/components/views/WelcomeCard";
import { dueDayLabel } from "@/lib/home/tasks";
import { inviterNameFor, listInvites } from "@/lib/invites/send";
import type { InviteRow } from "@/lib/invites/rules";
import { loadOnboarding } from "@/lib/onboarding/store";
import { onboardingKind, showCard } from "@/lib/onboarding/steps";
import { logoUrl } from "@/lib/orgs/logo";
import { dismissAction } from "../kom-igang/actions";
import { Suspense, type ReactNode } from "react";
import { HeroCalendarSlot, OrgCalendarSlot } from "@/components/calendar/CalendarSlots";
import { calendarResult } from "@/lib/calendar/events";
import type { Notice } from "@/lib/ui/messages";
import type { Locale } from "@/lib/i18n/config";
import { messages } from "@/lib/i18n/messages";
import { OrgDetailsForm } from "@/components/settings/OrgDetails";
import { ReopenKomIgang } from "@/components/settings/ReopenKomIgang";
import { MeetingFolderDetails, VoicesSetting } from "@/components/settings/MeetingSettings";
import { GoogleExportSetting } from "@/components/settings/GoogleExportSetting";
import { OldMinutesUpload } from "@/components/settings/OldMinutesUpload";
import { voiceEnrolOn } from "@/lib/voice/on";
import { loadMyVoice, orgVoiceCount } from "@/lib/voice/profile";
import { DriveAccountLostBanner } from "@/components/settings/DriveAccountLostBanner";
import { orgDriveAccount } from "@/lib/google/drive-account";
import { driveAccountView, driveResultOf, memberNames } from "@/lib/google/drive-account-rules";
import { blockedOwnerShares, blockedRevocationCount } from "@/lib/foretag/reconcile";
import { Skeleton } from "@/components/ui/skeleton";
import { OrgBoard } from "@/components/views/OrgBoard";
import { SettingsHashRedirect } from "@/components/views/SettingsHashRedirect";
import { loadMeetingList, withCounts, withTranscriptEnds, type MeetingListInfo } from "@/lib/meetings/list";
import { isRetiredTab, isSettingsCode, orgTab, orgTabHref, retiredTabHref, sectionForCode, settingsHref } from "@/lib/orgs/tabs";
import { chainItem, loadMeetingCards, readCardItems } from "@/lib/meetings/cards";
import type { MeetingCards } from "@/lib/meetings/takeaways";
import { orgModules } from "@/lib/orgs/modules";
import { OrgModules } from "@/components/settings/OrgModules";
import { accessOf } from "@/lib/orgs/access";
import { canCreateForetag } from "@/lib/foretag/gate";
import { PeoplePanel } from "@/components/groups/PeoplePanel";
import { boardRows } from "@/lib/people/board";
import { ForeningGroups } from "@/components/groups/ForeningGroups";
import type { PersonRow } from "@/lib/groups/people";
import { listTeams } from "@/lib/foretag/teams";
import { readMeetingSeconds } from "@/lib/meetings/duration";
import { hasTree, type GroupRow } from "@/lib/foretag/tree";
import { addTreePersonAction, setCoHeadAction, setManagerAction } from "../../foretag-actions";
import {
  addPersonAction,
  changeFormatAction,
  deleteMeetingAction,
  deleteOrgAction,
  endMeetingAction,
  deletePersonAction,
  leaveOrgAction,
  removeMemberAction,
  renamePersonAction,
  setMemberRoleAction,
  setPersonRoleAction,
  rotateInviteAction,
  updateOrgAction,
} from "../../actions";
import { Fresh } from "@/components/views/Fresh";
import { perfLog } from "@/lib/perf/log";

export const dynamic = "force-dynamic";
// "Avsluta mötet" (endMeetingAction) runs the final notes pass after its response, in after().
export const maxDuration = 300;

/** The tab's title: one word for every organisation (PR E). */
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("org");
  return { title: t("metaTitle") };
}

/** `read`, with its failure handled for now: awaited later, it still fails there (started early, awaited where used). */
function handled<T>(read: Promise<T>): Promise<T> {
  read.catch(() => {});
  return read;
}

/** How many old protocols were read in (0032), for "Läs in gamla protokoll" on Möten. A read failure only hides the line. */
async function safeHistoryCount(db: Awaited<ReturnType<typeof createSupabaseServerClient>>, orgId: string): Promise<number> {
  try {
    return (await historySummary(db, orgId)).count;
  } catch (err) {
    console.error("org page: history summary unavailable", (err as Error)?.message);
    return 0;
  }
}

/** The import "Läs in gamla protokoll" on Möten shows (0036): open, or finished and not yet closed. Never breaks the page. */
async function safeImportJob(orgId: string, viewerId: string | undefined): Promise<JobView | null> {
  if (!viewerId) return null;
  try {
    const admin = supabaseAdmin();
    const jobId = await currentJobId(admin, orgId);
    return jobId ? await jobView(admin, jobId, viewerId) : null;
  } catch (err) {
    console.error("org page: import job unavailable", (err as Error)?.message);
    return null;
  }
}

/** Has the user live read access for the protocol import (0034)? A read failure counts as no. */
async function safeDriveReadonly(userId: string): Promise<boolean> {
  try {
    return await hasImportAccess(userId);
  } catch (err) {
    console.error("org page: google scope unavailable", (err as Error)?.message);
    return false;
  }
}

/** The admin's sent invites (0038). Service role, so only after the admin check; never breaks the page. */
async function safeInvites(orgId: string): Promise<InviteRow[]> {
  try {
    return await listInvites(supabaseAdmin(), orgId);
  } catch (err) {
    console.error("org page: invites unavailable", (err as Error)?.message);
    return [];
  }
}

/** Members for the members panel. Service role, so only called after the member check (asMember). */
async function safeMembers(orgId: string): Promise<OrgMember[] | undefined> {
  try {
    return await orgMemberList(orgId);
  } catch (err) {
    console.error("org page: member emails unavailable", (err as Error)?.message);
    return undefined;
  }
}

/** The `?kalender=` result of "Koppla kalender" (from the start card or Inställningar) as the page notice. */
function calendarNotice(raw: string | undefined, locale: Locale): Notice | null {
  const result = calendarResult(raw);
  if (!result) return null;
  return { tone: result === "ok" || result === "fran" ? "success" : "danger", text: messages[locale].calendar.result[result], code: `kalender-${result}` };
}

/** Grupper's data (0054): the groups and each person's place. A failed read leaves the section out. */
async function loadGroupSettings(db: Awaited<ReturnType<typeof createSupabaseServerClient>>, orgId: string): Promise<{ groups: GroupRow[]; people: PersonRow[] } | null> {
  try {
    const [groups, people] = await Promise.all([listTeams(db, orgId), db.from("people").select("*").eq("org_id", orgId).order("name")]);
    if (people.error) throw new Error(people.error.message);
    return { groups, people: (people.data ?? []) as PersonRow[] };
  } catch (err) {
    console.error(`org page: groups: ${(err as Error).message}`);
    return null;
  }
}

/** Group names by id (0054), read as the user; a failed read only leaves the names out. */
async function safeGroupNames(db: Awaited<ReturnType<typeof createSupabaseServerClient>>, orgId: string): Promise<Map<string, string> | null> {
  try {
    return new Map((await listTeams(db, orgId)).map((g) => [g.id, g.name]));
  } catch (err) {
    console.error(`org page: group names: ${(err as Error).message}`);
    return null;
  }
}

/**
 * The Nästa möte card's templates (Standard, Tom, the förening's own format, its templates), the
 * one preselected (the viewer's last meeting here), and the profiles of the formats the card
 * needs to draw a page (prepared agendas' too). Read as the viewer (RLS); a failure only leaves the
 * page out (the card keeps its buttons).
 */
async function loadCardTemplates(
  db: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  orgId: string,
  me: string | null,
  def: Awaited<ReturnType<typeof orgDefaultFormat>>,
  rows: Awaited<ReturnType<typeof listOrgFormats>>,
  preparedIds: string[],
  locale: Locale,
  standardName: string,
): Promise<{ templates: StartTemplate[] | undefined; initial: string | undefined; profiles: Map<string, FormatProfile> }> {
  try {
    const [own, read, last] = await Promise.all([
      listTemplates(db, orgId),
      preparedIds.length ? db.from("format_profiles").select("id, profile").eq("org_id", orgId).in("id", preparedIds) : Promise.resolve({ data: [], error: null }),
      me
        ? lastTemplateMeeting(db, orgId, me)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (read.error) throw new Error(read.error.message);
    const profiles = new Map<string, FormatProfile>();
    for (const r of (read.data ?? []) as { id: string; profile: unknown }[]) {
      const profile = parseProfile(r.profile);
      if (profile) profiles.set(r.id, profile);
    }
    for (const tpl of own) profiles.set(tpl.profileId, tpl.profile);
    const defRow = rows.find((r) => r.id === def.id);
    const templates = startTemplates({
      standardName,
      tomName: formatName("tom", locale),
      def: { id: def.id, profile: def.profile, name: defRow?.custom ? formatLabel(defRow, locale) : formatName(def.profile.kind, locale) },
      templates: own.map((tpl) => ({ id: tpl.profileId, profile: tpl.profile, name: tpl.name })),
    });
    let lastRow = ((last.data ?? []) as { layout: string | null; format_profile_id: string | null }[])[0] ?? null;
    // A start from a standard kind (Tom, Veckomöte…) stored the row it ensured: match it by kind.
    // An older version of a template's format (the same format, saved twice before 0093): that template.
    let lastKind: string | null = null;
    if (lastRow?.format_profile_id && !templates.some((t) => "formatProfileId" in t.start && t.start.formatProfileId === lastRow!.format_profile_id)) {
      const { data } = await db.from("format_profiles").select("kind, profile").eq("org_id", orgId).eq("id", lastRow.format_profile_id).maybeSingle();
      lastKind = (data?.kind as string | undefined) ?? null;
      const same = data ? own.find((tpl) => canonical(tpl.profile) === canonical(parseProfile(data.profile))) : undefined;
      if (same) lastRow = { ...lastRow, format_profile_id: same.profileId };
    }
    return { templates, initial: initialTemplate(templates, lastRow && { ...lastRow, kind: lastKind }), profiles };
  } catch (err) {
    console.error(`org page: card templates: ${(err as Error).message}`);
    return { templates: undefined, initial: undefined, profiles: new Map() };
  }
}

export default async function OrgPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ fel?: string; klart?: string; flik?: string; import?: string; drive?: string; kalender?: string; valkommen?: string; drivekonto?: string }>;
}) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const { id } = await params;
  const locale = await getLocale();
  const t = await getTranslations("org");
  const { fel, klart, flik, import: openImport, drive, kalender, valkommen, drivekonto } = await searchParams;
  if (!isUuid(id)) notFound();
  const db = await createSupabaseServerClient();
  const notice = orgNotice(fel, klart, locale) ?? calendarNotice(kalender, locale);
  // Each read is a round trip to the database, so every read starts as soon as what it needs is
  // known, not in rounds. Those that need neither the role nor the tab start the moment the
  // viewer's membership row lands (`asMemberFirst`), all at once and alongside the org row: every
  // one runs as the user (the RLS client `db`, nothing else), and none runs at all for someone who
  // is not a member (a creator who left, 0107): they get the 404 below having read nothing.
  // No service-role read starts before the checks (the Testmöten's lengths included: they are
  // added after, `withTranscriptEnds`). Each is awaited where it is used (`handled` only keeps one
  // that fails before then from going unhandled; awaited, it fails the page as before).
  const user = db.auth.getUser();
  const orgRead = getOrg(db, id);
  const roleRead = user.then(({ data }) => (data.user ? memberRole(db, id, data.user.id) : null));
  // A read of the org's data, started only once a membership row exists (never awaited otherwise:
  // the 404 comes first).
  const asMemberFirst = <T,>(read: () => Promise<T>): Promise<T> =>
    handled(roleRead.then((r) => (r ? read() : Promise.reject(new Error("not a member")))));
  const peopleRead = asMemberFirst(() => listPeople(db, id));
  const meetingsRead = asMemberFirst(() => listMeetings(db, id));
  const formatRead = asMemberFirst(() => orgDefaultFormat(db, id));
  const formatsRead = asMemberFirst(() => listOrgFormats(db, id));
  // Förbered möte (0096): the upcoming agendas this viewer can see (RLS).
  const preparedRead = asMemberFirst(() => upcomingPreps(db, id, localDate(new Date())));
  const onboardingRead = asMemberFirst(() => loadOnboarding(db, id));
  // Who may open each Doc: the starter and recorded shares (no Drive call per page view).
  const docSharesRead = asMemberFirst(() => Promise.all([sharedMeetingIds(db), appCreatedFlags(db, id)]));
  // The tab is Möten unless the URL asks for another (or a settings notice takes an admin to
  // Inställningar; lib/orgs/tabs.ts orgTab): its meeting list (titles, Testmöten) and the meetings'
  // decision, task and Närvarande rows (read once: the cards and the list's counts) start now too.
  const surelyMoten = (!flik || (flik !== "installningar" && flik !== "personer")) && !isSettingsCode(notice?.code);
  const listOnly = { counts: false, lengths: false };
  const listEarly = surelyMoten ? asMemberFirst(() => loadMeetingList(db, id, t("titleAnd"), listOnly)) : null;
  const itemsOf = (meetings: Promise<{ id: string }[]>) =>
    meetings.then((ms) => readCardItems(db, ms.map((m) => m.id))).catch((err: Error) => {
      console.error(`org page: meeting items: ${err.message}`.slice(0, 200));
      return null;
    });
  const itemsEarly = surelyMoten ? itemsOf(meetingsRead) : null;
  // One round: the org, the signed-in user and their role (RLS reads; the role needs the user only).
  const [orgRow, userResult, memberRow] = await Promise.all([orgRead, user, roleRead]);
  const checkedAt = Date.now();
  // Members only, before any service-role read below (member e-mails, invites, Drive): a readable
  // org row alone is not membership (a creator who left, 0107).
  const access = asMember(orgRow, memberRow);
  if (!access) notFound();
  const { org, role } = access;
  // The Privat space (0045) is not a förening: it has its own page.
  if (org.kind === "privat") redirect("/privat");
  // The page is about meetings: the old Kunder and Översikt tabs land on Möten (an open import kept).
  if (isRetiredTab(flik)) redirect(retiredTabHref(id, { import: openImport, drive }));
  // Organisationer (0072): one page for every kind. The kind picks the words and the defaults;
  // what shows follows the org's modules (lib/orgs/modules.ts).
  const modules = orgModules(org);
  const company = org.kind === "foretag";
  const tab: OrgTab = orgTab({ flik, isAdmin: role === "admin", noticeCode: notice?.code, tree: modules.tree });
  const isAdmin = role === "admin";
  const me = userResult.data.user?.id ?? null;
  const settings = isAdmin && tab === "installningar";
  // "Läs in gamla protokoll" (admins, on Möten): the count, the Drive grant and a running import.
  const importHere = isAdmin && tab === "moten";
  // The meeting list's titles, Testmöten and counts (0048): only where the list shows.
  // Every service-role read here runs only after the checks above (the org readable; admin where said).
  const itemsRead = tab === "moten" ? (itemsEarly ?? itemsOf(meetingsRead)) : Promise.resolve(null);
  const listRead = tab === "moten" ? (listEarly ?? loadMeetingList(db, id, t("titleAnd"), listOnly)) : null;
  const meetingInfoRead: Promise<Record<string, MeetingListInfo>> = listRead
    ? Promise.all([listRead, itemsRead]).then(([info, items]) => withTranscriptEnds(items ? withCounts(info, items.map(chainItem)) : info))
    : Promise.resolve({});
  // Everything else the tab needs, each started now (or as soon as the reads it needs land).
  const membersRead = safeMembers(id);
  const historyRead = importHere ? safeHistoryCount(db, id) : Promise.resolve(0);
  // The meeting cards (title, who was there, ≤ 3 takeaways) and the imports the viewer reads. The AI
  // summary only for meetings whose transcript this viewer may read (lib/meetings/cards.ts).
  const cardsRead =
    tab === "moten"
      ? // The titles only (not the counts or lengths added to the list): it runs alongside those.
        Promise.all([meetingsRead, listRead ?? Promise.resolve({} as Record<string, MeetingListInfo>), itemsRead]).then(([meetings, meetingInfo, items]) =>
          loadMeetingCards(db, {
            orgId: id,
            userId: me,
            isAdmin,
            org,
            meetings: meetings.map((m) => ({ id: m.id, title: meetingInfo[m.id]?.title ?? null })),
            and: t("titleAnd"),
            locale: locale === "en" ? "en" : "sv",
            // Read once above (a failed read: the cards read them again themselves).
            items: items ?? undefined,
          }),
        )
      : Promise.resolve(undefined as MeetingCards | undefined);
  // The Nästa möte card's templates and the page each makes (lib/meetings/start-preview.ts): every
  // viewer who may start (`cardShowsTemplates`, PR D: the template shapes the Simon Says document).
  const cardFormatsRead =
    tab === "moten" && cardShowsTemplates({ isAdmin, company })
      ? Promise.all([getTranslations("start.hero"), formatRead, formatsRead]).then(([th, format, formats]) =>
          loadCardTemplates(db, id, me, format, formats, [], locale as Locale, th("standardTemplate")),
        )
      : Promise.resolve({ templates: undefined, initial: undefined, profiles: new Map<string, FormatProfile>() });
  // The Möten tab's Nästa möte card (the weekly loop), from the lists read as the viewer; the ended
  // meeting it recaps is read as soon as those land.
  const heroRead =
    tab === "moten"
      ? Promise.all([meetingsRead, meetingInfoRead, preparedRead, formatRead]).then(async ([meetings, meetingInfo, prepared, format]) => {
          const now = new Date();
          const input: HeroInput = {
            meetings: meetings.map((m) => ({ ...m, isTest: meetingInfo[m.id]?.isTest ?? false })),
            // Förbered möte, in the app (0096): the agendas prepared in Simon Says, shown on the card's
            // page in the org's default template (the one "Starta mötet" uses). Every org kind alike.
            prepared: prepared.map((p) => ({
              id: p.id,
              date: p.meeting_date,
              time: p.meeting_time,
              eventId: p.slot.startsWith("event:") ? p.slot.slice("event:".length) : null,
              title: p.title,
              profile: format.profile,
              items: p.items.map((i) => i.label),
            })),
            now,
            today: stockholmDay(now),
            // The card keeps its states (the calendar's next meeting, the template page); PR D only drops
            // Förbered itself (the hero hides its links: `docless`; no prepared agendas are passed).
            canPrepare: true,
            // A company runs several meetings at once (0050): the card follows the viewer's own.
            ...(company && me ? { onlyStartedBy: me } : {}),
          };
          const state = nextMeetingState(input);
          const about = state.kind === "ended" ? meetings.find((m) => m.id === state.meetingId) : undefined;
          const [aboutSeconds, aboutSummary] = about ? await Promise.all([readMeetingSeconds(about), loadSummaryStatus(db, about.id)]) : [null, null];
          return { input, state, about, aboutSeconds, aboutSummary };
        })
      : Promise.resolve(null);
  const [
    people,
    meetings,
    members,
    format,
    formats,
    historyCount,
    prepared,
    onboarding,
    meetingInfo,
    meetingCards,
    driveReadonly,
    importJob,
    invites,
    templateItems,
    driveAccount,
    [stuckShares, stuckOwners],
    voiceCount,
    voiceHint,
    tree,
    moreFeaturesOpen,
    [shared, flags],
    groupNames,
    cardFormats,
    heroData,
  ] = await Promise.all([
    peopleRead,
    meetingsRead,
    membersRead,
    formatRead,
    formatsRead,
    historyRead,
    preparedRead,
    onboardingRead,
    meetingInfoRead,
    cardsRead,
    // The protocol import (admins, Möten): has this admin's grant drive.readonly (the
    // incremental consent)? Read only here, for the import; never required anywhere else.
    importHere && me ? safeDriveReadonly(me) : Promise.resolve(false),
    importHere ? safeImportJob(id, me ?? undefined) : Promise.resolve(null),
    settings ? safeInvites(id) : Promise.resolve([] as InviteRow[]),
    // Mallar (0093): the org's templates, as the start card names them. A failure only hides the panel.
    settings
      ? Promise.all([listTemplates(db, id), getTranslations("formats.templates.summary")])
          .then(([list, words]): TemplateItem[] => {
            // What tells each apart ("Agenda: … · numrerad"), so an admin knows which one to name what.
            const descriptions = templateSummaries(
              list.map((tpl) => tpl.profile),
              summaryWordsOf(words),
            );
            return list.map(({ id: tid, name, fileKind, createdAt }, i) => ({ id: tid, name, fileKind, createdAt, description: descriptions[i] }));
          })
          .catch((err: Error) => {
            console.error(`org page: templates: ${err.message}`);
            return null;
          })
      : Promise.resolve(null),
    // 0070: the förening's own Drive account, for admins only (service role, never its token).
    isAdmin ? orgDriveAccount(id).catch(() => null) : Promise.resolve(null),
    settings ? Promise.all([blockedRevocationCount(id), blockedOwnerShares(id)]) : Promise.resolve([0, []] as [number, Awaited<ReturnType<typeof blockedOwnerShares>>]),
    // Röster (0081): how many members have added their voice (a number, never who), and a quiet
    // reminder in Kom igång for an admin who hasn't added theirs (hidden by its cookie).
    settings ? orgVoiceCount(db, id) : Promise.resolve(null),
    isAdmin && voiceEnrolOn()
      ? cookies().then(async (c): Promise<false | "add" | "stale"> => {
          if (c.get(VOICE_HINT_COOKIE)?.value === "0") return false;
          const v = await loadMyVoice(db);
          return v?.stale ? "stale" : v?.enrolled === false ? "add" : false;
        })
      : Promise.resolve(false as const),
    // Grupper (0054): the tree and everyone's place, read as the admin (RLS).
    settings || tab === "personer" ? loadGroupSettings(db, id) : Promise.resolve(null),
    // Fler funktioner (Inställningar): left open last time? Its cookie, so it paints as it was.
    settings ? cookies().then((c) => isOpenCookie(c.get(MORE_FEATURES_COOKIE)?.value)) : Promise.resolve(false),
    docSharesRead,
    // An org with the tree (0054, 0072): each meeting's group by name ("Hela föreningen" without one).
    modules.tree && tab === "moten" ? safeGroupNames(db, id) : Promise.resolve(null),
    cardFormatsRead,
    heroRead,
  ]);
  perfLog("org", renderedAt, { checked: checkedAt });
  const inviteUrl = `${appOrigin()}/join/${org.invite_code}`;
  const importBack = drive === "ok" || drive === "nej" || drive === "fel" || drive === "konto" ? drive : undefined;
  // After "Gå med" + "Vem av dessa är du?" (0051): who they are here and the next prepared meeting.
  const nextPrepared = prepared[0];
  const welcome =
    valkommen === "1" ? (
      <WelcomeCard
        orgId={org.id}
        orgName={org.name}
        name={people.find((p) => p.member_user_id === me)?.name ?? null}
        nextMeeting={nextPrepared ? `${dueDayLabel(nextPrepared.meeting_date, locale === "en" ? "en" : "sv")}${nextPrepared.meeting_time ? ` ${nextPrepared.meeting_time.slice(0, 5)}` : ""}` : null}
      />
    ) : null;
  const driveView = driveAccountView(driveAccount, me ?? "", org.meeting_folder_id ?? null, memberNames(people, members ?? []));
  const board = boardRows(people, members ?? []);
  // People placed in the tree: the "Alla ser alla möten" confirm (Funktioner) says how many.
  const placed = settings && tree ? tree.people.filter((p) => p.group_id).length : 0;
  // Members no admin-linked name stands for: turning the tree on leaves them unplaced (0054).
  // Admins see everything either way: never counted.
  const adminLinked = new Set(people.flatMap((p) => (p.member_user_id && !p.self_linked_at ? [p.member_user_id] : [])));
  const unplaced = settings ? (members ?? []).filter((m) => m.role !== "admin" && !adminLinked.has(m.userId)).length : 0;
  const topLabel = (await getTranslations("foretag.teams"))("top");
  // Who the viewer's meetings are (0050), for an org with the tree, on Möten.
  const tv = await getTranslations("foretag.visibility");
  const myGroup = groupNames ? ((people as { member_user_id?: string | null; group_id?: string | null }[]).find((p) => p.member_user_id === me && p.group_id)?.group_id ?? null) : null;
  const visibilityNote = !groupNames
    ? undefined
    : isAdmin ? tv("admin") : myGroup && groupNames.get(myGroup) ? tv("placed", { group: groupNames.get(myGroup)! }) : tv("unplaced");
  const listed = groupNames
    ? meetings.map((m) => {
        // Who a meeting is for, only when it narrows it down: never "the whole company" / "Högsta nivån".
        const label = m.group_id ? (groupNames.get(m.group_id) ?? null) : null;
        return { ...m, forGroup: label && label !== topLabel ? label : null };
      })
    : meetings.map((m) => ({ ...m, private: false }));
  const docAccess = docAccessFor(
    meetings.map((m) => ({ ...m, app_created_doc: flags.get(m.id) ?? null })),
    me,
    shared,
  );

  // The Möten tab's Nästa möte card (the weekly loop), from the lists read above as the viewer.
  let hero: ReactNode = null;
  if (heroData) {
    const { input, state, about, aboutSeconds, aboutSummary } = heroData;
    const heroProps: Omit<NextMeetingHeroProps, "state" | "calendar"> = {
      orgId: org.id,
      docless: startsDocless(org),
      foretag: company,
      templates: cardFormats.templates,
      initialTemplate: cardFormats.initial,
      templatesHref: isAdmin && cardFormats.templates ? `${settingsHref(org.id, "moten")}#mallar` : undefined,
      today: stockholmDay(new Date()),
      meeting: about
        ? {
            id: about.id,
            title: meetingInfo[about.id]?.title ?? null,
            startedAt: about.started_at,
            endedAt: about.ended_at,
            durationSeconds: aboutSeconds,
            decisions: meetingInfo[about.id]?.decisions ?? 0,
            tasks: meetingInfo[about.id]?.tasks ?? 0,
          }
        : null,
      summary: aboutSummary,
      more: canRunTestMeeting(userResult.data.user?.email) && (state.kind !== "live" && state.kind !== "ending") ? <MeetingMoreMenu orgId={org.id} /> : null,
    };
    // Only "not prepared" and "prepared" can change with the calendar; the card holds its size meanwhile.
    hero =
      me && org.calendar_id && (state.kind === "prepared" || state.kind === "unprepared") ? (
        <Suspense fallback={<NextMeetingHero {...heroProps} state={state} pending />}>
          <HeroCalendarSlot org={org} userId={me} input={input} hero={heroProps} match={{ people, memberEmails: new Map((members ?? []).map((m) => [m.userId, m.email.toLowerCase()])) }} />
        </Suspense>
      ) : (
        <NextMeetingHero {...heroProps} state={state} />
      );
  }

  return (
    <>
      <Fresh renderedAt={renderedAt} live />
      <OrgDetailView
        org={org}
        isAdmin={role === "admin"}
        userId={userResult.data.user?.id ?? null}
        inviteUrl={inviteUrl}
        members={members}
        people={people}
        meetings={listed}
        meetingInfo={meetingInfo}
        meetingCards={meetingCards}
        logoUrl={logoUrl(org.id, org.logo_updated_at)}
        komIgang={
          <>
            {welcome}
            {/* Kom igång for every org (0073): the steps and words follow the org's kind and chosen preset. */}
            {/* A förening sees it on every tab but Inställningar (as before); a company on Möten only
                (its Personer tab is the full-width tree canvas). */}
            {role === "admin" && onboarding && showCard(onboarding, { kind: onboardingKind(org.kind), preset: onboarding?.preset ?? null }) && (onboardingKind(org.kind) === "foretag" ? tab === "moten" : tab !== "installningar") && (
              <KomIgangCard orgId={org.id} kind={onboardingKind(org.kind)} state={onboarding} onDismiss={dismissAction.bind(null, org.id, true)} voiceHint={voiceHint} />
            )}
            {isAdmin && tab === "moten" && <SettingsHashRedirect href={orgTabHref(org.id, "installningar")} />}
            {driveView?.lost && !settings && <DriveAccountLostBanner email={driveView.email} href={`${orgTabHref(org.id, "installningar")}&del=moten`} />}
          </>
        }
        docAccess={docAccess}
        viewerEmail={userResult.data.user?.email ?? null}
        notice={notice}
        docless={startsDocless(org)}
        visibilityNote={visibilityNote}
        membersEditPeople={!company}
        statusFlag={org.kind === "forening"}
        inviteFlag={org.kind === "forening"}
        modulesSettings={settings ? <OrgModules org={org} modules={modules} access={accessOf(org)} mayForetag={canCreateForetag(userResult.data.user?.email)} placed={placed} unplaced={unplaced} /> : undefined}
        tabs={{
          active: tab,
          href: (t) => orgTabHref(org.id, t),
          // Personer (0050, 0072): the tree, read by everyone (RLS), edited by admins.
          people: modules.tree ? (tab === "personer" && tree && me ? <PeoplePanel orgId={org.id} isAdmin={isAdmin} userId={me} groups={tree.groups} people={tree.people} members={members ?? []} /> : null) : undefined,
        }}
        // Personer without the tree: "Vem ser vilka möten?" sits in Fler funktioner.
        settingsSection={settings ? (sectionForCode(notice?.code) ?? (flik === "personer" ? "funktioner" : undefined)) : undefined}
        moreFeaturesOpen={moreFeaturesOpen}
        importOld={
          importHere ? (
            <OldMinutesImport
              orgId={org.id}
              historyCount={historyCount}
              importAccess={{
                driveReadonly,
                email: userResult.data.user?.email ?? null,
                meetingFolder: org.meeting_folder_id ? { id: org.meeting_folder_id, name: org.meeting_folder_name ?? t("meetingFolderFallback") } : null,
              }}
              importJob={importJob}
              docless={startsDocless(org)}
              tree={hasTree(org)}
              // Back from Google's consent (`?import=1`, the protokoll route): the import opens.
              initial={openImport === "1" && !(importJob && isOpen(importJob.status)) ? { phase: "import", consent: importBack } : undefined}
            />
          ) : undefined
        }
        boardFromWebsite={
          // "Hämta styrelsen från webbplatsen" (a förening's, 0072): in Fler funktioner, only on a click.
          settings && org.kind === "forening" && org.website_url ? <BoardFromWebsite orgId={org.id} website={org.website_url} /> : undefined
        }
        boardList={
          settings
            ? (memberControls, linkActions) => (
                <OrgBoard
                  orgId={org.id}
                  orgName={org.name}
                  rows={board}
                  inviteUrl={inviteUrl}
                  myEmail={userResult.data.user?.email?.toLowerCase() ?? null}
                  invites={invites}
                  inviterName={inviterNameFor(people.find((p) => p.member_user_id === me)?.name, userResult.data.user?.user_metadata)}
                  memberControls={memberControls}
                  linkActions={linkActions}
                  myName={userResult.data.user ? accountPersonName(userResult.data.user) || null : null}
                />
              )
            : undefined
        }
        groupSettings={
          tree && me ? (
            <ForeningGroups
              org={org}
              userId={me}
              groups={tree.groups}
              people={tree.people}
              members={members ?? []}
              actions={{ setManager: setManagerAction, setCoHead: setCoHeadAction, addPerson: addTreePersonAction }}
            />
          ) : undefined
        }
        detailsSettings={
          settings ? (
            <OrgDetailsForm
              boardFetch={false}
              org={{
                id: org.id,
                name: org.name,
                logoUpdatedAt: org.logo_updated_at ?? null,
                iconOriginalAt: org.icon_original_at ?? null,
                iconCrop: org.icon_crop ?? null,
                iconBg: org.icon_bg ?? null,
                profile: { about: org.about ?? null, website_url: org.website_url ?? null, facebook_url: org.facebook_url ?? null, instagram_url: org.instagram_url ?? null },
              }}
            />
          ) : undefined
        }
        reopenKomIgang={
          settings && onboarding && !showCard(onboarding, { kind: onboardingKind(org.kind), preset: onboarding.preset ?? null }) ? (
            <ReopenKomIgang orgId={org.id} reopen={onboarding.dismissedAt ? dismissAction.bind(null, org.id, false) : undefined} />
          ) : undefined
        }
        templatesSettings={
          settings && templateItems ? <TemplatesSettings orgId={org.id} templates={templateItems} /> : undefined
        }
        folderSettings={
          settings ? (
            // PR D: the protocol lives in Simon Says. Google only as "Spara i Google Docs" (0094): the
            // meeting folder and the org's Drive account show while it is on. Old minutes as files.
            <GoogleExportSetting
              orgId={org.id}
              on={org.google_export === true}
              ready={Boolean(org.meeting_folder_id) && Boolean(driveView && driveView.folderPicked && !driveView.lost)}
              // Sign-in asks for no Drive: turning it on asks Google for the org's Drive account
              // first, unless one is connected and working. Not where the account can't be connected
              // (a Företag, as connectDriveAccount refuses).
              accountUsable={Boolean(driveView && !driveView.lost)}
              connectable={!company}
              // With groups (the tree) nothing is ever exported (exportable()), and a Företag can't
              // connect a Drive account: no switch at all.
              unavailable={hasTree(org) || company}
              driveResult={driveResultOf(drivekonto)}
              drive={
                <MeetingFolderDetails
                  orgId={org.id}
                  orgName={org.name}
                  folderName={org.meeting_folder_name ?? null}
                  folderSet={Boolean(org.meeting_folder_id)}
                  pickerEnabled={pickerEnabled(getEnv())}
                  driveAccount={driveView}
                  driveResult={driveResultOf(drivekonto)}
                  stuckShares={stuckShares}
                  stuckOwners={stuckOwners}
                />
              }
              extra={<OldMinutesUpload orgId={org.id} tree={hasTree(org)} />}
            />
          ) : undefined
        }
        languageSettings={
          settings ? <MeetingLanguageSetting orgId={org.id} value={isMeetingLanguage(org.meeting_language) ? org.meeting_language : null} /> : undefined
        }
        voiceSettings={settings ? <VoicesSetting count={voiceCount} total={members?.length ?? null} /> : undefined}
        calendarSettings={
          settings && me ? (
            // Google's answer streams in; the rest of the page never waits for it (todo #14). The
            // placeholder holds the form's place, so nothing below it moves.
            <Suspense fallback={<Skeleton className="h-36 rounded-md" />}>
              <OrgCalendarSlot orgId={org.id} userId={me} org={org} />
            </Suspense>
          ) : undefined
        }
        summarySettings={
          settings ? (
            <SummarySettingsForm
              orgId={org.id}
              mode={org.summary_mode ?? "missed"}
              people={summaryOptions(people, members)}
            />
          ) : undefined
        }
        formatCard={
          // The stadgar module (0072): formats and the learned format, a förening's.
          modules.stadgar && <FormatCard
            orgId={org.id}
            // PR D: the format applies to the in-app document; no Drive needed.
            current={{ kind: format.profile.kind, name: formatName(format.profile.kind, locale), id: format.id, profile: format.profile }}
            isAdmin={role === "admin"}
            formats={formats}
            changeFormat={changeFormatAction}
            pickerEnabled={pickerEnabled(getEnv())}
          />
        }
        liveMeetingHref={(meetingId) => `/meetings/${meetingId}`}
        startMeeting={hero}
        actions={{
          rotateInvite: rotateInviteAction,
          addPerson: addPersonAction,
          renamePerson: renamePersonAction,
          setPersonRole: setPersonRoleAction,
          deletePerson: deletePersonAction,
          deleteMeeting: deleteMeetingAction,
          endMeeting: endMeetingAction,
          updateOrg: updateOrgAction,
          deleteOrg: deleteOrgAction,
          removeMember: removeMemberAction,
          leaveOrg: leaveOrgAction,
          setMemberRole: setMemberRoleAction,
        }}
      />
    </>
  );
}
