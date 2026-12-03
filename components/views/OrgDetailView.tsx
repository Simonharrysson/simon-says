import { CountUp } from "@/components/motion/CountUp";
import { OrgHeaderSwitch } from "@/components/orgs/OrgHeaderSwitch";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { AppLink } from "@/components/ui/AppLink";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { ButtonLink, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import { CopyField } from "@/components/ui/CopyField";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconArrowRight, IconChevronDown, IconMic, IconPlay, IconPlus, IconRefresh, IconStop, IconUsers } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { SubmitButton } from "@/components/ui/SubmitButton";
import type { MeetingStatus } from "@/lib/db/types";
import { canEndFromOrgPage } from "@/lib/meetings/access";
import { docUrl } from "@/lib/ui/meetings";
import type { Notice } from "@/lib/ui/messages";
import { DocAccessButton } from "./DocAccessButton";
import { NoticeBanner } from "./NoticeBanner";
import type { DocAccess } from "@/lib/docs/access-state";
import { OrgSettings } from "@/components/settings/OrgSettings";
import { settingsHref, type SettingsSectionId } from "@/lib/orgs/tabs";
import { OrgTabsShell } from "./OrgTabsShell";
import { PersonRow } from "./PersonRow";
import { OrgIcon } from "@/components/onboarding/OrgIcon";
import type { OrgProfile } from "@/lib/orgs/profile";
import { OrgAbout } from "./OrgAbout";
import { NextMeetingHero } from "./NextMeetingHero";
import { MeetingsPanel } from "./MeetingCards";
import type { MeetingCards } from "@/lib/meetings/takeaways";

export { MEETINGS_SHOWN, splitMeetings } from "./MeetingCards";
import type { MeetingListInfo } from "@/lib/meetings/list";
import type { OrgWording } from "@/lib/orgs/modules";

export interface OrgDetailMeeting {
  id: string;
  status: MeetingStatus;
  started_at: string;
  ended_at: string | null;
  doc_id: string | null;
  started_by: string | null;
  /** A förening with groups (0054): who the meeting is for ("Utveckling", "Hela föreningen"); absent without groups. */
  forGroup?: string | null;
  /** A Privat möte (0054): only the starter and admins see it. */
  private?: boolean;
}

export interface OrgDetailViewProps {
  /** `about` and the links (0044, todo #13) show in the header when set. */
  org: { id: string; name: string; share_transcript: boolean; show_on_status: boolean; require_task_fields?: boolean; invite_attendees?: boolean } & Partial<OrgProfile>;
  isAdmin: boolean;
  userId: string | null;
  inviteUrl: string;
  /** Members (email, role), oldest first. Omitted when unavailable. */
  members?: { userId: string; email: string; role: "admin" | "member" }[];
  people: { id: string; name: string; role?: string | null; email?: string | null; member_user_id?: string | null }[];
  meetings: OrgDetailMeeting[];
  /** Per meeting id: title, Testmöte, decision and task counts (`loadMeetingList`). Missing: the date only. */
  meetingInfo?: Record<string, MeetingListInfo>;
  /** Möten: each meeting's card (title, who was there, ≤ 3 takeaways) and the imports (lib/meetings/cards.ts). */
  meetingCards?: MeetingCards;
  /**
   * Admins, Inställningar: the one board list (`OrgBoard`, also Kom igång's step 2), given each
   * member's account controls by user id and the invite link's "Skapa ny länk".
   */
  boardList?: (memberControls: Record<string, ReactNode>, linkActions: ReactNode) => ReactNode;
  /** Admins: the Inställningar section the page notice is about (`sectionForCode`, lib/orgs/tabs.ts); `?del=` wins. */
  settingsSection?: SettingsSectionId;
  /** The förening's logo (0035), shown next to its name; null: the first letter. */
  logoUrl?: string | null;
  /** The "Kom igång" card (admins, onboarding not done), above everything else. */
  komIgang?: ReactNode;
  /** The viewer's sign-in address: meeting Docs are shared to it. */
  viewerEmail?: string | null;
  /** Per meeting id; a meeting not in the map is `open` (e.g. the /design gallery). */
  docAccess?: Record<string, DocAccess>;
  notice: Notice | null;
  /** The Nästa möte card (`NextMeetingHero`) while no meeting is running. Omitted: no card. */
  startMeeting?: ReactNode;
  /** Link to start a meeting (Task 7). Hidden until the live page exists. */
  startMeetingHref?: string;
  /** Admins: "Bjud in via mejl" (`InviteByEmail`), in the Bjud in panel under the link. */
  inviteByEmail?: ReactNode;
  /** The meeting-format card (`FormatCard`), shown above the people panel. */
  formatCard?: ReactNode;
  /** Admins: "Sammanfattning efter mötet" (`SummarySettingsForm`, 0037), Inställningar → Efter mötet. */
  summarySettings?: ReactNode;
  /** Admins: name, logo and "Om oss" (`OrgDetailsForm`), Inställningar → Föreningen. */
  detailsSettings?: ReactNode;
  /** Admins, Kom igång hidden or done: "Visa Kom igång igen" (`ReopenKomIgang`), under Föreningen. */
  reopenKomIgang?: ReactNode;
  /** Admins: the org's templates (`TemplatesSettings`, 0093), Inställningar → Möten. */
  templatesSettings?: ReactNode;
  /** Admins: the meeting folder (`MeetingFolderSetting`), Inställningar → Möten. */
  folderSettings?: ReactNode;
  /** Admins: voices (`VoicesSetting`), Inställningar → Möten. */
  voiceSettings?: ReactNode;
  /** Inställningar → Möten: Mötesspråk (0084). */
  languageSettings?: ReactNode;
  /** Admins: "Mötenas kalender" (`OrgCalendarForm`, 0046), Inställningar → Möten. */
  calendarSettings?: ReactNode;
  /** Inställningar → Styrelsen och medlemmar: Grupper (0054, admins), right after the board. */
  groupSettings?: ReactNode;
  /** Members may edit the people list (false for a Företag, 0050: admins only). Default true. */
  membersEditPeople?: boolean;
  /** An org with the tree (0050, 0072): who the viewer's meetings are, above Möten. */
  visibilityNote?: string;
  /** Admins: Funktioner (`OrgModules`, 0072), Inställningar → its own section. */
  modulesSettings?: ReactNode;
  /** The org's words (0072): a förening's board, or a team (företag, annat). Default: förening. */
  wording?: OrgWording;
  /** "Ladda upp" (0074): the org's meetings start without a Google Doc. */
  docless?: boolean;
  /** A Företag: where it has its own word ("Företagets vyer", `org.company.*`), that one. */
  company?: boolean;
  /** Inställningar: the status page switch (a förening only, 0072). Default: shown. */
  statusFlag?: boolean;
  /** Inställningar: the guest invites switch (a förening only, 0067/0072). Default: shown. */
  inviteFlag?: boolean;
  /**
   * Link into a meeting's live page (Task 7), e.g. id => `/meetings/${id}`. Any member may
   * continue a running meeting (and one abandoned < 2 h ago) there. Hidden when absent.
   */
  liveMeetingHref?: (meetingId: string) => string;
  /**
   * The tabs: when given, a tab bar shows under the header. "moten": start and the meeting list;
   * "oversikt": `overview`; "installningar" (admins only): the board, invites, format, settings and
   * deleting the förening. `href` builds the links. Without tabs everything shows on one page.
   */
  tabs?: { active: OrgTab; href: (tab: OrgTab) => string; overview?: ReactNode; people?: ReactNode };
  actions: {
    rotateInvite: FormAction;
    addPerson: FormAction;
    renamePerson: FormAction;
    /** Admins: set or clear a person's role (hidden `orgId`, `personId`, field `role`). */
    setPersonRole?: FormAction;
    deletePerson: FormAction;
    deleteMeeting: FormAction;
    /** Admins and the starter: end a live meeting (hidden `orgId`, `meetingId`). */
    endMeeting?: FormAction;
    updateOrg: FormAction;
    deleteOrg: FormAction;
    /** Admins: remove a member (hidden `orgId`, `userId`). */
    removeMember?: FormAction;
    /** Leave the org yourself (hidden `orgId`). */
    leaveOrg?: FormAction;
    /** Admins: make a member admin or take admin away (hidden `orgId`, `userId`, `role` = admin | member). */
    setMemberRole?: FormAction;
  };
}

/**
 * A member's account controls, shown on their row of the board list (Inställningar). Admins can
 * make others admin or take it away, and remove members; everyone can leave. The last admin is
 * offered neither stepping down nor leaving (the DB refuses both too, migration 0031): the row
 * says what to do instead.
 */
function MemberControls({
  member: m,
  me,
  org,
  isAdmin,
  adminCount,
  memberCount,
  actions,
  words,
}: {
  member: { userId: string; email: string; role: "admin" | "member" };
  me: boolean;
  org: { id: string; name: string };
  isAdmin: boolean;
  adminCount: number;
  memberCount: number;
  actions: OrgDetailViewProps["actions"];
  /** The org's words (`useOrgWords`): "föreningens", "företagets" or "organisationens". */
  words: (key: string) => string;
}) {
  const t = useTranslations("org");
  const label = m.email || t("unknownMember");
  const lastAdmin = m.role === "admin" && adminCount <= 1;
  const roleForm = (role: "admin" | "member") => ({ orgId: org.id, userId: m.userId, role });

  let controls: ReactNode = null;
  if (me) {
    controls = lastAdmin ? (
      memberCount > 1 && <span className="text-sm text-ink-3">{t("lastAdminLeave")}</span>
    ) : (
      <>
        {isAdmin && actions.setMemberRole && (
          <ConfirmAction
            action={actions.setMemberRole}
            hidden={roleForm("member")}
            trigger={t("stepDown")}
            triggerVariant="ghost"
            title={t("stepDownTitle", { org: org.name })}
            description={t("stepDownText")}
            confirmLabel={t("stepDown")}
            pendingLabel={t("saving")}
            confirmVariant="primary"
          />
        )}
        {actions.leaveOrg && (
          <ConfirmAction
            action={actions.leaveOrg}
            hidden={{ orgId: org.id }}
            trigger={t("leave")}
            triggerVariant="ghost"
            title={t("leaveTitle", { org: org.name })}
            description={words("leaveText")}
            confirmLabel={words("leaveConfirm")}
            pendingLabel={t("leaving")}
          />
        )}
      </>
    );
  } else if (isAdmin) {
    controls = (
      <>
        {actions.setMemberRole &&
          (m.role === "member" ? (
            <ConfirmAction
              action={actions.setMemberRole}
              hidden={roleForm("admin")}
              trigger={t("makeAdmin")}
              triggerVariant="ghost"
              title={t("makeAdminTitle", { name: label })}
              description={words("makeAdminText")}
              confirmLabel={t("makeAdmin")}
              pendingLabel={t("saving")}
              confirmVariant="primary"
            />
          ) : (
            <ConfirmAction
              action={actions.setMemberRole}
              hidden={roleForm("member")}
              trigger={t("removeAdmin")}
              triggerVariant="ghost"
              title={t("removeAdminTitle", { name: label })}
              description={t("removeAdminText")}
              confirmLabel={t("removeAdmin")}
              pendingLabel={t("saving")}
              confirmVariant="primary"
            />
          ))}
        {actions.removeMember && (
          <ConfirmAction
            action={actions.removeMember}
            hidden={{ orgId: org.id, userId: m.userId }}
            trigger={t("remove")}
            triggerVariant="ghost"
            title={t("removeTitle", { name: label })}
            description={words("removeText")}
            confirmLabel={t("removeConfirm")}
            pendingLabel={t("removing")}
          />
        )}
      </>
    );
  }

  return controls;
}

export type OrgTab = "moten" | "oversikt" | "personer" | "installningar";
// The page is about meetings: no Kunder tab (its data and the customer page stay, lib/orgs/tabs.ts).
const TABS: { id: OrgTab; label: "tabMeetings" | "tabOverview" | "tabPeople" | "tabSettings"; adminOnly?: boolean; module?: "people" }[] = [
  { id: "moten", label: "tabMeetings" },
  { id: "oversikt", label: "tabOverview" },
  // The tree module (0072): only when the page passes its panel.
  { id: "personer", label: "tabPeople", module: "people" },
  { id: "installningar", label: "tabSettings", adminOnly: true },
];

/**
 * A label in the org's words (0072): `org.company.<key>` for a Företag when there is one, then
 * `org.team.<key>` for a team (företag, annat), else `org.<key>` (a förening).
 */
export function useOrgWords(wording: OrgWording | undefined, company = false) {
  const t = useTranslations("org") as unknown as { (key: string): string; has: (key: string) => boolean };
  return (key: string): string =>
    company && t.has(`company.${key}`) ? t(`company.${key}`) : wording === "team" && t.has(`team.${key}`) ? t(`team.${key}`) : t(key);
}

/** Everyone in the list plus members nobody has named yet, the same count as Personer shows. */
function peopleTotal(people: OrgDetailViewProps["people"], members: OrgDetailViewProps["members"]): number {
  return people.length + (members ?? []).filter((m) => !people.some((p) => p.member_user_id === m.userId)).length;
}


export function OrgDetailView(props: OrgDetailViewProps) {
  const { org, isAdmin, userId, inviteUrl, members, people, meetings, notice, startMeetingHref, liveMeetingHref, tabs, actions, logoUrl, komIgang, inviteByEmail } = props;
  const t = useTranslations("org");
  const w = useOrgWords(props.wording, props.company);
  const tc = useTranslations("common");
  // A live meeting wins over one whose notes are still being finished.
  const active = meetings.find((m) => m.status === "live") ?? meetings.find((m) => m.status === "ending");
  // Any member may continue the running meeting from their own device (Meet-like presence).
  const running = liveMeetingHref && active?.status === "live" && userId !== null ? active : null;
  // Without tabs (older callers) everything an admin has shows on the one page, as before.
  const tab: OrgTab = tabs?.active ?? "moten";

  const invitePanel = (
    <Panel title={t("inviteTitle")} titleId="invite-title" id="bjud-in" className="scroll-mt-6">
      <div className="flex flex-col gap-3">
        {inviteByEmail && (
          <section aria-labelledby="invite-email-title" className="flex flex-col gap-3 border-b border-line pb-5">
            <h3 id="invite-email-title" className="text-sm font-semibold">
              {t("inviteByEmail")}
            </h3>
            {inviteByEmail}
          </section>
        )}
        <p className="text-sm text-ink-3">
          {inviteByEmail ? t("orShareLink") : ""}
          {t("inviteLinkText")}
        </p>
        <CopyField id="invite-url" value={inviteUrl} label={t("inviteLinkLabel")} />
        {isAdmin && (
          <div>
            <ConfirmAction
              action={actions.rotateInvite}
              hidden={{ orgId: org.id }}
              trigger={t("newLink")}
              triggerVariant="ghost"
              triggerIcon={<IconRefresh size={18} />}
              title={t("newLinkTitle")}
              description={t("newLinkText")}
              confirmLabel={t("newLink")}
              confirmVariant="primary"
              pendingLabel={t("creating")}
            />
          </div>
        )}
      </div>
    </Panel>
  );

  // Each member's account controls, for their row of the board list (Inställningar).
  const memberControls: Record<string, ReactNode> = {};
  for (const m of members ?? []) {
    memberControls[m.userId] = (
      <MemberControls
        member={m}
        me={userId !== null && m.userId === userId}
        org={org}
        isAdmin={isAdmin}
        adminCount={(members ?? []).filter((x) => x.role === "admin").length}
        memberCount={(members ?? []).length}
        actions={actions}
        words={w}
      />
    );
  }

  const panel = <OrgPanels {...props} tab={tab} invitePanel={invitePanel} memberControls={memberControls} />;
  const peopleCount = peopleTotal(people, members);

  return (
    <div className="mx-auto w-full max-w-page px-gutter flex flex-col gap-6">
      <PageHeader
        back={{ href: "/orgs", label: t("back") }}
        title={
          <span className="flex items-center gap-4">
            <OrgIcon name={org.name} src={logoUrl} size="md" />
            <span className="min-w-0">{org.name}</span>
          </span>
        }
        titleAside={<OrgHeaderSwitch />}
        meta={
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Badge tone={isAdmin ? "info" : "neutral"}>{isAdmin ? t("youAreAdmin") : t("youAreMember")}</Badge>
              <CountUp className="text-sm text-ink-3" text={t("counts", { people: peopleCount, meetings: meetings.length })} />
            </div>
            <OrgAbout profile={org} label={props.wording === "team" ? w("onlineLabel") : undefined} />
          </div>
        }
        actions={
          // On Möten the Nästa möte card has "Fortsätt mötet"; elsewhere the header keeps it.
          running && liveMeetingHref && !(tabs && tab === "moten") ? (
            <ButtonLink href={liveMeetingHref(running.id)} variant="primary" size="lg" icon={<IconPlay size={18} />}>
              {t("resume")}
            </ButtonLink>
          ) : (
            startMeetingHref && (
              <ButtonLink href={startMeetingHref} variant="primary" size="lg" icon={<IconMic />}>
                {t("startMeeting")}
              </ButtonLink>
            )
          )
        }
      />
      {tabs ? (
        <OrgTabsShell
          key={org.id}
          active={tab}
          label={w("tabsLabel")}
          loadingLabel={tc("loading")}
          settingsNav={isAdmin}
          tabs={TABS.filter((x) => (isAdmin || !x.adminOnly) && (!x.module || tabs[x.module] !== undefined)).map((x) => ({ id: x.id, label: t(x.label), href: tabs.href(x.id) }))}
          between={
            <>
              <NoticeBanner notice={notice} />
              {komIgang}
            </>
          }
        >
          {tab === "oversikt" ? tabs.overview : tab === "personer" ? tabs.people : panel}
        </OrgTabsShell>
      ) : (
        <>
          <NoticeBanner notice={notice} />
          {komIgang}
          {panel}
        </>
      )}
    </div>
  );
}

/** Möten and Inställningar of OrgDetailView (split out so the tab shell can hold them). */
function OrgPanels(props: OrgDetailViewProps & { tab: OrgTab; invitePanel: ReactNode; memberControls: Record<string, ReactNode> }) {
  const { org, isAdmin, userId, members, people, meetings, meetingInfo, viewerEmail, startMeeting, liveMeetingHref, tabs, actions, tab, invitePanel, memberControls } = props;
  const t = useTranslations("org");
  const w = useOrgWords(props.wording, props.company);
  const access = (m: OrgDetailMeeting): DocAccess => props.docAccess?.[m.id] ?? "open";
  const starter = (m: OrgDetailMeeting) => members?.find((x) => x.userId === m.started_by)?.email || t("starterFallback");
  // A live meeting wins over one whose notes are still being finished.
  // Every running meeting gets its own Nästa möte card with its own Avsluta: a company can run
  // several at once (0050). Live ones first, then those whose notes are being finished. The cards
  // below never repeat them.
  const actives = [...meetings.filter((m) => m.status === "live"), ...meetings.filter((m) => m.status === "ending")];
  const settingsHere = isAdmin && (!tabs || tab === "installningar");
  const meetingsHere = !tabs || tab === "moten";
  return (
    <>
      {meetingsHere && props.visibilityNote && (
        <p className="flex items-start gap-2 text-sm text-ink-2" data-visibility-note>
          <IconUsers size={16} className="mt-[0.15rem] flex-none text-ink-3" />
          <span>{props.visibilityNote}</span>
        </p>
      )}
      {meetingsHere && (
        <div className={isAdmin ? "flex flex-col gap-6" : "grid grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] items-start gap-6 max-[56rem]:grid-cols-[minmax(0,1fr)]"}>
          <div className="flex flex-col gap-6">
            {actives.length ? (
              // The Nästa möte card's running states: live ("Fortsätt mötet") or the notes being finished.
              actives.map((active) => (
              <NextMeetingHero
                key={active.id}
                orgId={org.id}
                state={active.status === "live" ? { kind: "live", meetingId: active.id } : { kind: "ending", meetingId: active.id }}
                meeting={{ id: active.id, title: null, startedAt: active.started_at, endedAt: active.ended_at, decisions: 0, tasks: 0 }}
                continueHref={active.status === "live" && userId !== null && liveMeetingHref ? liveMeetingHref(active.id) : null}
                liveDoc={
                  // "Ladda upp" (0074): no Google Doc, the notes live in Simon Says (the live page shows them).
                  !active.doc_id ? (
                    <p>
                      {t("activeTextNoDoc")}
                      {t("activeAutoEnd")}
                    </p>
                  ) : access(active) !== "open" && active.started_by !== userId ? (
                    <div className="flex flex-col items-start gap-2">
                      <p>
                        {t("activeText")}
                        {t("activeAutoEnd")}
                      </p>
                      <DocAccessButton
                        meetingId={active.id}
                        docHref={docUrl(active.doc_id!)}
                        starter={starter(active)}
                        email={viewerEmail}
                        askOnly={access(active) === "ask"}
                      />
                    </div>
                  ) : (
                    <p>
                      {t.rich("activeTextLink", {
                        link: (chunks) => (
                          <a href={docUrl(active.doc_id!)} target="_blank" rel="noopener noreferrer">
                            {chunks}
                          </a>
                        ),
                      })}
                      {t("activeAutoEnd")}
                    </p>
                  )
                }
                endAction={
                  // Ending it from here (admins and its starter): the one place; the cards below never repeat it.
                  active.status === "live" && actions.endMeeting && canEndFromOrgPage(isAdmin ? "admin" : "member", active.started_by === userId) ? (
                    <ConfirmAction
                      action={actions.endMeeting}
                      hidden={{ orgId: org.id, meetingId: active.id }}
                      trigger={t("endMeeting")}
                      triggerIcon={<IconStop size={16} />}
                      triggerVariant="ghost"
                      title={t("endMeetingTitle")}
                      description={t("endMeetingText")}
                      confirmLabel={t("endMeeting")}
                      pendingLabel={t("ending")}
                    />
                  ) : undefined
                }
              />
              ))
            ) : (
              startMeeting
            )}
            <MeetingsPanel
              meetings={meetings}
              info={meetingInfo}
              cards={props.meetingCards}
              orgId={org.id}
              isAdmin={isAdmin}
              userId={userId}
              viewerEmail={viewerEmail}
              liveMeetingHref={liveMeetingHref}
              docless={props.docless}
              activeIds={actives.map((m) => m.id)}
            />
          </div>

          {/* Members: who is in the förening and the invite link; admins have all of it under Inställningar. */}
          {!isAdmin && (
            <div className="flex flex-col gap-6">
              {/* A company's people list is the admins' (0050 RLS): members read it under Personer. */}
              {props.membersEditPeople !== false && <PeoplePanel orgId={org.id} people={people} members={members} isAdmin={false} actions={actions} />}
              {invitePanel}
              {actions.leaveOrg && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                  <p className="text-sm text-ink-3">{w("leaveHint")}</p>
                  <ConfirmAction
                    action={actions.leaveOrg}
                    hidden={{ orgId: org.id }}
                    trigger={w("leaveConfirm")}
                    triggerVariant="ghost"
                    title={t("leaveTitle", { org: org.name })}
                    description={w("leaveText")}
                    confirmLabel={w("leaveConfirm")}
                    pendingLabel={t("leaving")}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {settingsHere && (
        <OrgSettings
          {...props}
          memberControls={memberControls}
          rotateInvite={
            <ConfirmAction
              action={actions.rotateInvite}
              hidden={{ orgId: org.id }}
              trigger={t("newLink")}
              triggerVariant="ghost"
              triggerIcon={<IconRefresh size={18} />}
              title={t("newLinkTitle")}
              description={t("newLinkText")}
              confirmLabel={t("newLink")}
              confirmVariant="primary"
              pendingLabel={t("creating")}
            />
          }
        />
      )}
    </>
  );
}

/** The account line under a person (0035): linked to a member, or invited by e-mail. */
function personStatus(
  p: OrgDetailViewProps["people"][number],
  members: OrgDetailViewProps["members"],
  t: (key: "hasAccount" | "hasAccountEmail" | "invited", values?: { email: string }) => string,
): string | null {
  const member = p.member_user_id ? members?.find((m) => m.userId === p.member_user_id) : undefined;
  if (member) return member.email ? t("hasAccountEmail", { email: member.email }) : t("hasAccount");
  if (p.email) return t("invited", { email: p.email });
  return null;
}

function PeoplePanel({
  orgId,
  people,
  members,
  isAdmin,
  actions,
}: {
  orgId: string;
  people: OrgDetailViewProps["people"];
  members?: OrgDetailViewProps["members"];
  isAdmin: boolean;
  actions: OrgDetailViewProps["actions"];
}) {
  // Members nobody has named yet (0035): shown here too, so the list holds everyone (audit U3).
  const t = useTranslations("org");
  const unnamed = (members ?? []).filter((m) => !people.some((p) => p.member_user_id === m.userId));
  return (
    <Panel flush title={t("peopleTitle")} titleId="people-title" actions={<CountUp className="text-sm text-ink-3" text={String(people.length + unnamed.length)} />}>
      <p className="text-sm text-ink-3 -mt-2 px-6 pb-4">
        {t("peopleText")}
        {isAdmin && (
          <>
            {" "}
            {t.rich("peopleBoardLink", { link: (chunks) => <AppLink href={settingsHref(orgId, "styrelsen")}>{chunks}</AppLink> })}
          </>
        )}
      </p>
      <form action={actions.addPerson} className="flex items-end gap-2 px-6 pb-4">
        <input type="hidden" name="orgId" value={orgId} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Label className="sr-only" htmlFor="new-person">
            {t("newPersonLabel")}
          </Label>
          <Input id="new-person" name="name" placeholder={t("newPersonPlaceholder")} required maxLength={100} autoComplete="off" />
        </div>
        <SubmitButton icon={<IconPlus />} pendingLabel={t("adding")}>
          {t("add")}
        </SubmitButton>
      </form>
      {people.length === 0 && unnamed.length === 0 ? (
        <div className="px-6 pb-6">
          <EmptyState title={t("noPeopleTitle")}>
            <p>{t("noPeopleText")}</p>
          </EmptyState>
        </div>
      ) : (
        <ul aria-labelledby="people-title">
          <Presence>
            {people.map((person) => (
              <PersonRow
                key={person.id}
                orgId={orgId}
                person={person}
                status={personStatus(person, members, t)}
                renamePerson={actions.renamePerson}
                setPersonRole={isAdmin ? actions.setPersonRole : undefined}
                deletePerson={actions.deletePerson}
              />
            ))}
            {unnamed.map((m) => (
              <PresenceLi key={m.userId}>
                <div className="flex min-h-14 items-center gap-3 border-t border-line px-6 py-3 [li:first-child>&]:border-t-0">
                  <span className="grid size-8 flex-none place-items-center rounded-full bg-sunk text-2xs font-semibold text-ink-3" aria-hidden="true">?</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-[0.1rem]">
                    <span className="font-medium wrap-anywhere">{m.email}</span>
                    <span className="text-sm text-ink-3">{t("unnamedMember")}</span>
                  </span>
                  {isAdmin && (
                    <a className={buttonVariants({ size: "sm" })} href={settingsHref(orgId, "styrelsen")}>
                      {t("linkToName")}
                    </a>
                  )}
                </div>
              </PresenceLi>
            ))}
          </Presence>
        </ul>
      )}
    </Panel>
  );
}
