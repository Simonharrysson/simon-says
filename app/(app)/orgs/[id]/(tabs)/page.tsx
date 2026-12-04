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
import { OverviewView } from "@/components/views/OverviewView";
import { after } from "next/server";
import { CustomerGrid, type CustomerGridProps } from "@/components/customers/CustomerGrid";
import { loadCustomerGrid, type CustomerGrid as CustomerGridData } from "@/lib/customers/load";
import { refreshCustomerLogo } from "@/lib/customers/logos";
import { listGoals, listGoalSuggestions, loadOverview, type OrgGoal, type OrgGoalSuggestion } from "@/lib/dashboard/load";
import { historySummary } from "@/lib/history/store";
import { currentJobId, jobView } from "@/lib/history/jobs";
import { isOpen, type JobView } from "@/lib/history/progress";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { Overview } from "@/lib/dashboard/overview";
import { isUuid } from "@/lib/db/ids";
import { appCreatedFlags, sharedMeetingIds } from "@/lib/docs/access";
import { docAccessFor } from "@/lib/docs/access-state";
import { orgMemberList, type OrgMember } from "@/lib/db/members";
import { accountPersonName, getOrg, listMeetings, listPeople, myRole } from "@/lib/db/orgs";
import { formatLabel, formatName } from "@/lib/formats/standard";
import { parseProfile, type FormatProfile } from "@/lib/formats/schema";
import { cardShowsTemplates, initialTemplate, lastTemplateMeeting, startTemplates, type StartTemplate } from "@/lib/meetings/start-preview";
import { canonical, listOrgFormats, orgDefaultFormat } from "@/lib/formats/store";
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
import { loadMyVoice, orgVoiceCount } from "@/lib/voice/profile";
import { DriveAccountLostBanner } from "@/components/settings/DriveAccountLostBanner";
import { orgDriveAccount } from "@/lib/google/drive-account";
import { driveAccountView, driveResultOf, memberNames } from "@/lib/google/drive-account-rules";
import { blockedOwnerShares, blockedRevocationCount } from "@/lib/foretag/reconcile";
import { Skeleton } from "@/components/ui/skeleton";
import { OrgBoard } from "@/components/views/OrgBoard";
import { SettingsHashRedirect } from "@/components/views/SettingsHashRedirect";
import { loadMeetingList, type MeetingListInfo } from "@/lib/meetings/list";
import { isRetiredTab, orgTab, orgTabHref, sectionForCode, settingsHref } from "@/lib/orgs/tabs";
import { loadMeetingCards } from "@/lib/meetings/cards";
import type { MeetingCards } from "@/lib/meetings/takeaways";
import { orgModules, orgWording } from "@/lib/orgs/modules";
import { OrgModules } from "@/components/settings/OrgModules";
import { PeoplePanel } from "@/components/groups/PeoplePanel";
import { boardRows } from "@/lib/people/board";
import { ForeningGroups } from "@/components/groups/ForeningGroups";
import type { PersonRow } from "@/lib/groups/people";
import { listTeams } from "@/lib/foretag/teams";
import { readMeetingSeconds } from "@/lib/meetings/duration";
import { hasTree, type GroupRow } from "@/lib/foretag/tree";
import { addTreePersonAction, setCoHeadAction, setGroupsAction, setManagerAction } from "../../foretag-actions";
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

export const dynamic = "force-dynamic";
// "Avsluta mötet" (endMeetingAction) runs the final notes pass after its response, in after().
export const maxDuration = 300;

const EMPTY_OVERVIEW: Overview = {
  meetingCount: 0,
  firstMeeting: null,
  imported: { count: 0, first: null, last: null },
};
/** The tab's title in the org's own word: Förening, Företag or Organisation (an unknown org: Förening). */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const t = await getTranslations("org");
  const { id } = await params;
  const kind = isUuid(id) ? await orgKind(id) : null;
  return { title: t(kind === "foretag" ? "company.metaTitle" : orgWording(kind) === "team" ? "team.metaTitle" : "metaTitle") };
}

/** The org's kind as the viewer may read it (RLS: members only), or null. */
async function orgKind(id: string): Promise<string | null> {
  try {
    const db = await createSupabaseServerClient();
    const { data } = await db.from("orgs").select("kind").eq("id", id).maybeSingle();
    return (data?.kind as string | undefined) ?? null;
  } catch {
    return null;
  }
}

/** The Översikt tab's data, read with the user's client (RLS: members of this org only). */
async function safeOverview(
  db: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  orgId: string,
  isAdmin: boolean,
): Promise<{ overview: Overview; goals: OrgGoal[]; ownGoals: OrgGoal[]; suggestions: OrgGoalSuggestion[]; historyCount: number } | null> {
  try {
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) return null;
    const viewer = { userId: user.id, isAdmin };
    const [overview, goals, own, suggestions, historyCount] = await Promise.all([
      loadOverview(db, orgId, viewer),
      // The goals people write are the whole org's ('alla', 0095). RLS shows an admin only their
      // most specific set, so an admin's 'alla' set is read with the service role (the page has
      // checked they are an admin of this org); a member's set is 'alla' already.
      isAdmin ? listGoals(supabaseAdmin(), orgId, null) : listGoals(db, orgId, viewer),
      // An admin's older narrower set (Admins or Bara jag, from imports), shown read-only.
      isAdmin ? listGoals(db, orgId, viewer) : Promise.resolve([] as OrgGoal[]),
      // Goals someone named in a meeting (0095): admins only (RLS), never throws.
      isAdmin ? listGoalSuggestions(db, orgId) : Promise.resolve([]),
      // Imported protocols (0032); a read failure only hides the line, never the overview.
      historySummary(db, orgId).then(
        (h) => h.count,
        (err) => {
          console.error("org page: history summary unavailable", (err as Error)?.message);
          return 0;
        },
      ),
    ]);
    const ownGoals = own.length && own[0].tier !== "alla" ? own : [];
    return { overview, goals, ownGoals, suggestions, historyCount };
  } catch (err) {
    console.error("org page: overview unavailable", (err as Error)?.message);
    return null;
  }
}

/**
 * The customers (0086): the viewer's briefs (their tier, 0083) and the customers they may read,
 * one card per customer, read with their own client. Never breaks the page: a failure hides them.
 * Icons not fetched yet are fetched after the response (from the customer's own site only).
 */
async function safeCustomerGrid(
  db: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  orgId: string,
  user: { id: string } | null,
  isAdmin: boolean,
  withCustomers: boolean,
): Promise<CustomerGridData | null> {
  if (!user) return null;
  try {
    const grid = await loadCustomerGrid(db, orgId, { id: user.id, isAdmin }, withCustomers);
    if (grid.fetchLogos.length) {
      after(async () => {
        for (const c of grid.fetchLogos) await refreshCustomerLogo(orgId, c.id, c.host).catch(() => null);
      });
    }
    return grid;
  } catch (err) {
    console.error("org page: customers unavailable", (err as Error)?.message);
    return null;
  }
}

/** The import the admin's Översikt shows (0036): open, or finished and not yet closed. Never breaks the page. */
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

/** Members for the members panel. Service role, so only called after RLS let us read the org. */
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
  const { id } = await params;
  const locale = await getLocale();
  const t = await getTranslations("org");
  const { fel, klart, flik, import: openImport, drive, kalender, valkommen, drivekonto } = await searchParams;
  if (!isUuid(id)) notFound();
  const db = await createSupabaseServerClient();
  const org = await getOrg(db, id);
  if (!org) notFound();
  // The Privat space (0045) is not a förening: it has its own page.
  if (org.kind === "privat") redirect("/privat");
  // The page is about meetings: the old Kunder tab (?flik=kunder) lands on Möten.
  if (isRetiredTab(flik)) redirect(orgTabHref(id, "moten"));
  const role = await myRole(db, id);
  // Organisationer (0072): one page for every kind. The kind picks the words and the defaults;
  // what shows follows the org's modules (lib/orgs/modules.ts).
  const modules = orgModules(org);
  const wording = orgWording(org.kind);
  const company = org.kind === "foretag";
  const notice = orgNotice(fel, klart, locale) ?? calendarNotice(kalender, locale);
  const tab: OrgTab = orgTab({ flik, isAdmin: role === "admin", noticeCode: notice?.code, tree: modules.tree });
  const [people, meetings, members, userResult, format, formats, dashboard, prepared, onboarding] = await Promise.all([
    listPeople(db, id),
    listMeetings(db, id),
    safeMembers(id),
    db.auth.getUser(),
    orgDefaultFormat(db, id),
    listOrgFormats(db, id),
    tab === "oversikt" ? safeOverview(db, id, role === "admin") : Promise.resolve(null),
    // Förbered möte (0096): the upcoming agendas this viewer can see (RLS).
    upcomingPreps(db, id, localDate(new Date())),
    loadOnboarding(db, id),
  ]);
  // The meeting list's titles, Testmöten and counts (0048): only where the list shows.
  const meetingInfo: Record<string, MeetingListInfo> = tab === "moten" ? await loadMeetingList(db, id, t("titleAnd")) : {};
  // The meeting cards (title, who was there, ≤ 3 takeaways) and the imports the viewer reads. The AI
  // summary only for meetings whose transcript this viewer may read (lib/meetings/cards.ts).
  const meetingCards: MeetingCards | undefined =
    tab === "moten"
      ? await loadMeetingCards(db, {
          orgId: id,
          userId: userResult.data.user?.id ?? null,
          isAdmin: role === "admin",
          org,
          meetings: meetings.map((m) => ({ id: m.id, title: meetingInfo[m.id]?.title ?? null })),
          and: t("titleAnd"),
          locale: locale === "en" ? "en" : "sv",
        })
      : undefined;
  const inviteUrl = `${appOrigin()}/join/${org.invite_code}`;
  const isAdmin = role === "admin";
  // The protocol import (admins, Översikt): has this admin's grant drive.readonly (the
  // incremental consent)? Read only here, for the import; never required anywhere else.
  const driveReadonly = isAdmin && tab === "oversikt" && userResult.data.user ? await safeDriveReadonly(userResult.data.user.id) : false;
  // Service role, so only after the role check above said admin.
  const importJob = isAdmin && tab === "oversikt" ? await safeImportJob(id, userResult.data.user?.id) : null;
  // The page is about meetings: no Kunder tab and no Kunder pointer. An org without the Kunder
  // module still sees the subjects grid on Översikt (0086), as before.
  const grid = tab === "oversikt" && !modules.customers ? await safeCustomerGrid(db, id, userResult.data.user ?? null, role === "admin", false) : null;
  const gridProps = (g: CustomerGridData): Omit<CustomerGridProps, "orgId"> => ({ cards: g.cards, stale: g.stale, generatedAt: g.generatedAt });
  const importBack = drive === "ok" || drive === "nej" || drive === "fel" || drive === "konto" ? drive : undefined;
  const me = userResult.data.user?.id ?? null;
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
  const invites = isAdmin && tab === "installningar" ? await safeInvites(id) : [];
  const settings = isAdmin && tab === "installningar";
  // Mallar (0093): the org's templates, as the start card names them. A failure only hides the panel.
  const templateItems: TemplateItem[] | null = settings
    ? await listTemplates(db, id)
        .then((list) => list.map(({ id: tid, name, fileKind, createdAt }) => ({ id: tid, name, fileKind, createdAt })))
        .catch((err: Error) => {
          console.error(`org page: templates: ${err.message}`);
          return null;
        })
    : null;
  // 0070: the förening's own Drive account, for admins only (service role, never its token).
  const driveAccount = isAdmin ? await orgDriveAccount(id).catch(() => null) : null;
  const driveView = driveAccountView(driveAccount, me ?? "", org.meeting_folder_id ?? null, memberNames(people, members ?? []));
  const [stuckShares, stuckOwners] = settings ? await Promise.all([blockedRevocationCount(id), blockedOwnerShares(id)]) : [0, []];
  const board = boardRows(people, members ?? []);
  // Röster (0081): how many members have added their voice (a number, never who), and a quiet
  // reminder in Kom igång for an admin who hasn't added theirs (hidden by its cookie).
  const voiceCount = settings ? await orgVoiceCount(db, id) : null;
  const voiceHint =
    isAdmin && Boolean(getEnv().PYANNOTE_API_KEY) && (await cookies()).get(VOICE_HINT_COOKIE)?.value !== "0" && (await loadMyVoice(db))?.enrolled === false;
  // Grupper (0054): the tree and everyone's place, read as the admin (RLS).
  const tree = settings || tab === "personer" ? await loadGroupSettings(db, id) : null;
  // Who may open each Doc: the starter and recorded shares (no Drive call per page view).
  const [shared, flags] = await Promise.all([sharedMeetingIds(db), appCreatedFlags(db, id)]);
  // An org with the tree (0054, 0072): each meeting's group by name ("Hela föreningen" without one).
  const groupNames = modules.tree && tab === "moten" ? await safeGroupNames(db, id) : null;
  // People placed in the tree: the Funktioner off confirm says how many.
  const placed = settings && tree ? tree.people.filter((p) => p.group_id).length : 0;
  const tp = await getTranslations("foretag.picker.forening");
  const topLabel = (await getTranslations("foretag.teams"))("top");
  // Who the viewer's meetings are (0050), for an org with the tree, on Möten.
  const tv = await getTranslations("foretag.visibility");
  const myGroup = groupNames ? ((people as { member_user_id?: string | null; group_id?: string | null }[]).find((p) => p.member_user_id === me && p.group_id)?.group_id ?? null) : null;
  const visibilityNote = !groupNames
    ? undefined
    : wording === "team"
      ? isAdmin ? tv("admin") : myGroup && groupNames.get(myGroup) ? tv("placed", { group: groupNames.get(myGroup)! }) : tv("unplaced")
      : isAdmin ? tv("adminForening") : myGroup && groupNames.get(myGroup) ? tv("placedForening", { group: groupNames.get(myGroup)! }) : tv("unplacedForening");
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
  // Its templates and the page each makes (lib/meetings/start-preview.ts): every viewer who may
  // start (`cardShowsTemplates`, PR D: the template shapes the Simon Says document).
  const cardFormats =
    tab === "moten" && cardShowsTemplates({ isAdmin, company })
      ? await loadCardTemplates(db, id, me, format, formats, [], locale as Locale, (await getTranslations("start.hero"))("standardTemplate"))
      : { templates: undefined, initial: undefined, profiles: new Map<string, FormatProfile>() };
  if (tab === "moten") {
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
            durationSeconds: await readMeetingSeconds(about),
            decisions: meetingInfo[about.id]?.decisions ?? 0,
            tasks: meetingInfo[about.id]?.tasks ?? 0,
          }
        : null,
      summary: about ? await loadSummaryStatus(db, about.id) : null,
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
          {/* A förening sees it on every tab but Inställningar (as before); a company on Möten only. */}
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
      wording={wording}
      company={company}
      docless={startsDocless(org)}
      visibilityNote={visibilityNote}
      membersEditPeople={!company}
      statusFlag={org.kind === "forening"}
      inviteFlag={org.kind === "forening"}
      modulesSettings={settings ? <OrgModules org={org} modules={modules} placed={placed} setTree={setGroupsAction} /> : undefined}
      tabs={{
        active: tab,
        href: (t) => orgTabHref(org.id, t),
        // Personer (0050, 0072): the tree, read by everyone (RLS), edited by admins.
        people: modules.tree ? (tab === "personer" && tree && me ? <PeoplePanel orgId={org.id} isAdmin={isAdmin} userId={me} groups={tree.groups} people={tree.people} members={members ?? []} /> : null) : undefined,
        overview:
          tab === "oversikt" ? (
            <OverviewView
              orgId={org.id}
              isAdmin={role === "admin"}
              overview={dashboard?.overview ?? EMPTY_OVERVIEW}
              goals={(dashboard?.goals ?? []).map((g) => ({ id: g.id, title: g.title, why: g.why, doneAt: g.done_at ?? null, fromMeetingId: g.from_meeting_id ?? null }))}
              narrowGoals={dashboard?.ownGoals.length ? { tier: dashboard.ownGoals[0].tier, goals: dashboard.ownGoals.map((g) => ({ title: g.title, why: g.why })) } : undefined}
              suggestions={dashboard?.suggestions ?? []}
              historyCount={dashboard?.historyCount ?? 0}
              customers={grid ? <CustomerGrid orgId={org.id} {...gridProps(grid)} /> : null}
              loadError={!dashboard}
              importAccess={{
                driveReadonly,
                email: userResult.data.user?.email ?? null,
                meetingFolder: org.meeting_folder_id ? { id: org.meeting_folder_id, name: org.meeting_folder_name ?? t("meetingFolderFallback") } : null,
              }}
              importJob={importJob}
              docless={startsDocless(org)}
              tree={hasTree(org)}
              initialGoalsPhase={isAdmin && openImport === "1" && !(importJob && isOpen(importJob.status)) ? { phase: "import", consent: importBack } : undefined}
            />
          ) : undefined,
      }}
      settingsSection={settings ? (sectionForCode(notice?.code) ?? (flik === "personer" ? "styrelsen" : undefined)) : undefined}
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
                team={wording === "team"}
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
            actions={{ setManager: setManagerAction, setCoHead: setCoHeadAction, addPerson: addTreePersonAction, setGroups: setGroupsAction }}
          />
        ) : undefined
      }
      detailsSettings={
        settings ? (
          <OrgDetailsForm
            boardFetch={org.kind === "forening"}
            kind={org.kind}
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
                team={wording === "team"}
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
  );
}
