import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { Onboarding, type OnboardingProps } from "@/components/onboarding/Onboarding";
import { ForeningGroups } from "@/components/groups/ForeningGroups";
import { PeopleTree } from "@/components/groups/PeopleTree";
import { NoticeBanner } from "@/components/views/NoticeBanner";
import { isUuid } from "@/lib/db/ids";
import { docModeOf } from "@/lib/orgs/doc-mode";
import { orgMemberList, type OrgMember } from "@/lib/db/members";
import { upgradeLegacyIcons } from "@/lib/orgs/icon-upgrade";
import { getOrg, listPeople, myRole } from "@/lib/db/orgs";
import { getEnv, pickerEnabled } from "@/lib/env";
import { FormatCard } from "@/components/views/FormatCard";
import { formatName } from "@/lib/formats/standard";
import { listOrgFormats, orgDefaultFormat } from "@/lib/formats/store";
import { listTeams } from "@/lib/foretag/teams";
import { historySummary } from "@/lib/history/store";
import { safeCalendarConnected } from "@/lib/calendar/load";
import { calendarResult } from "@/lib/calendar/events";
import { loadOnboarding } from "@/lib/onboarding/store";
import { isStepFor, onboardingKind, resumeStep, stepFromNumber, type GuideContext, type OnboardingState } from "@/lib/onboarding/steps";
import { orgTabHref } from "@/lib/orgs/tabs";
import { changeFormatAction } from "../../actions";
import { addTreePersonAction, setCoHeadAction, setGroupsAction, setManagerAction } from "../../foretag-actions";
import { appOrigin } from "@/lib/origin";
import { boardRows } from "@/lib/people/board";
import { peopleTree, type PersonRow } from "@/lib/groups/people";
import type { InviteRow } from "@/lib/invites/rules";
import { inviterNameFor, listInvites } from "@/lib/invites/send";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { orgDriveAccount } from "@/lib/google/drive-account";
import { driveAccountView, driveResultOf, memberNames } from "@/lib/google/drive-account-rules";
import { blockedRevocationCount } from "@/lib/foretag/reconcile";
import { canRunTestMeeting } from "@/lib/testmeeting/admin";
import { orgNotice } from "@/lib/ui/messages";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("common"))("metaKomIgang"), robots: { index: false, follow: false } };
}

const EMPTY: OnboardingState = { done: [], skipped: [], completedAt: null, dismissedAt: null, preset: null };
type Db = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** The people and groups the tree step shows, read as the admin (RLS); a failed read: no tree. */
async function treeData(db: Db, orgId: string): Promise<{ groups: Awaited<ReturnType<typeof listTeams>>; people: PersonRow[] } | null> {
  try {
    const [groups, people] = await Promise.all([listTeams(db, orgId), db.from("people").select("*").eq("org_id", orgId).order("name")]);
    if (people.error) throw new Error(people.error.message);
    return { groups, people: (people.data ?? []) as PersonRow[] };
  } catch (err) {
    console.error(`onboarding: tree: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Kom igång (todo #5; every org since 0073): the admins set it up one calm step at a time.
 * `?steg=1..n` (or a step's id, or `klart`) opens a step; without it the first step not done yet.
 * Members go to the org. An org from before onboarding has no row: the steps still work, progress
 * is not stored. Once an admin has hidden it ("Dölj" on the card) it is gone: every setting it
 * touched lives in Inställningar, so the link leads there.
 *
 * A Företag (0050) gets the same guide without the förening-only steps, and none of their data is
 * read here (formats, history, invites, the meeting folder's Drive account: lib/foretag/guard.ts).
 */
export default async function OnboardingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ steg?: string; drivekonto?: string; kalender?: string; fel?: string }> }) {
  const { id } = await params;
  const { steg, drivekonto, kalender, fel } = await searchParams;
  if (!isUuid(id)) notFound();
  const db = await createSupabaseServerClient();
  const found = await getOrg(db, id);
  if (!found) notFound();
  // A logo from before 0076 becomes a square icon once, before the HTML carries its URL.
  const [org] = await upgradeLegacyIcons([found]);
  if (org.kind === "privat") redirect("/privat");
  const role = await myRole(db, id);
  if (role === null) notFound();
  if (role !== "admin") redirect(`/orgs/${id}`);
  const kind = onboardingKind(org.kind);
  const company = kind === "foretag";

  const locale = await getLocale();
  const [state, people, members, user, tree] = await Promise.all([
    loadOnboarding(db, id),
    listPeople(db, id),
    orgMemberList(id).catch((): OrgMember[] => []),
    db.auth.getUser(),
    company || org.groups_enabled ? treeData(db, id) : Promise.resolve(null),
  ]);
  if (state?.dismissedAt) redirect(company ? `/orgs/${id}?flik=installningar` : orgTabHref(id, "installningar"));
  const s = state ?? EMPTY;
  const ctx: GuideContext = { kind, preset: s.preset ?? null };
  const userId = user.data.user?.id ?? "";
  const calendarBack = calendarResult(kalender);
  // A step by number or id; back from Google's calendar consent (`?kalender=`): the calendar step.
  const asked = steg && isStepFor(ctx, steg) ? steg : stepFromNumber(steg, ctx);
  const step = steg === "klart" ? "klart" : (asked ?? (calendarBack && isStepFor(ctx, "kalender") ? "kalender" : null) ?? resumeStep(s, ctx) ?? "klart");
  const calendarConnected = userId ? await safeCalendarConnected(userId) : false;

  const common = {
    initialStep: step,
    state: s,
    board: boardRows(people, members),
    inviteUrl: `${appOrigin()}/join/${org.invite_code}`,
    myEmail: user.data.user?.email?.toLowerCase() ?? null,
    pickerEnabled: pickerEnabled(getEnv()),
    calendar: { connected: calendarConnected, result: calendarBack },
    canTestMeeting: canRunTestMeeting(user.data.user?.email),
  } satisfies Partial<OnboardingProps>;
  const orgProps = {
    id,
    name: org.name,
    kind,
    logoUpdatedAt: org.logo_updated_at ?? null,
    iconOriginalAt: org.icon_original_at ?? null,
    iconCrop: org.icon_crop ?? null,
    iconBg: org.icon_bg ?? null,
    folderSet: Boolean(org.meeting_folder_id),
    folderName: org.meeting_folder_name ?? null,
    docMode: docModeOf(org),
    profile: { about: org.about ?? null, website_url: org.website_url ?? null, facebook_url: org.facebook_url ?? null, instagram_url: org.instagram_url ?? null },
  };
  const treeActions = { setManager: setManagerAction, setCoHead: setCoHeadAction, addPerson: addTreePersonAction };
  // A refusal from the tree's forms comes back here (`from=kom-igang`, `?fel=`).
  const notice = orgNotice(fel, undefined, locale);
  const noticeNode = notice ? <NoticeBanner notice={notice} /> : null;

  if (company) {
    // "Vilka jobbar här?": the tree's list (name, e-mail, who they report to); the database's tree
    // rules decide every write (0062/0063).
    const list = tree ? peopleTree(tree.people, tree.groups, members, userId) : [];
    return (
      <Onboarding
        {...common}
        org={orgProps}
        invites={[]}
        inviterName=""
        formatCard={null}
        historyCount={0}
        peopleTree={
          <>
            {noticeNode}
            <PeopleTree orgId={id} isAdmin people={list} actions={treeActions} hidden={{ from: "kom-igang" }} />
          </>
        }
      />
    );
  }

  // Service role for the invites and the Drive account: only after the admin check above.
  const [format, formats, history, invites, driveAccount, stuckShares] = await Promise.all([
    orgDefaultFormat(db, id),
    listOrgFormats(db, id),
    historySummary(db, id).catch(() => ({ count: 0 })),
    listInvites(supabaseAdmin(), id).catch((): InviteRow[] => []),
    // The förening's Drive account (never its token).
    orgDriveAccount(id).catch(() => null),
    blockedRevocationCount(id),
  ]);
  const groups = org.groups_enabled ? tree : { groups: [], people: [] as PersonRow[] };

  return (
    <Onboarding
      {...common}
      org={orgProps}
      invites={invites}
      inviterName={inviterNameFor(people.find((x) => x.member_user_id === userId)?.name, user.data.user?.user_metadata)}
      driveAccount={driveAccountView(driveAccount, userId, org.meeting_folder_id ?? null, memberNames(people, members))}
      stuckShares={stuckShares}
      driveResult={driveResultOf(drivekonto)}
      peopleTree={
        groups ? (
          <>
            {noticeNode}
            <ForeningGroups
              org={org}
              userId={userId}
              groups={groups.groups}
              people={groups.people}
              members={members}
              actions={{ ...treeActions, setGroups: setGroupsAction }}
              hidden={{ from: "kom-igang" }}
            />
          </>
        ) : undefined
      }
      formatCard={
        // Nothing saved yet: the card shows the Veckomöte that Fortsätt makes (as the step did).
        <FormatCard
          orgId={id}
          current={
            format.id
              ? { kind: format.profile.kind, name: formatName(format.profile.kind, locale), id: format.id, profile: format.profile }
              : { kind: "veckomote", name: formatName("veckomote", locale) }
          }
          isAdmin
          formats={formats}
          changeFormat={changeFormatAction}
          pickerEnabled={pickerEnabled(getEnv())}
        />
      }
      historyCount={history.count}
    />
  );
}
