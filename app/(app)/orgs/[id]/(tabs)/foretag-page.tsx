import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { OrgMemorySlot } from "@/components/settings/OrgMemorySlot";
import { Skeleton } from "@/components/ui/skeleton";
import { ForetagView, type ForetagTab } from "@/components/foretag/ForetagView";
import type { OrgRow } from "@/lib/db/types";
import { CompanyDetailsForm } from "@/components/settings/OrgDetails";
import { loadForetagPage } from "@/lib/foretag/page";
import { logoUrl } from "@/lib/orgs/logo";
import { appOrigin } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { orgNotice } from "@/lib/ui/messages";
import { stockholmDay } from "@/lib/home/tasks";
import { nextMeetingState } from "@/lib/meetings/next-meeting";
import { loadSummaryStatus } from "@/lib/meetings/recap";
import { addTreePersonAction, renameForetagAction, setManagerAction } from "../../foretag-actions";
import { deleteOrgAction, leaveOrgAction, rotateInviteAction, setMemberRoleAction } from "../../actions";
import { dismissAction } from "../kom-igang/actions";
import { KomIgangCard } from "@/components/onboarding/KomIgangCard";
import { loadOnboarding } from "@/lib/onboarding/store";
import { showCard } from "@/lib/onboarding/steps";

const TABS: ForetagTab[] = ["moten", "kunder", "personer", "installningar"];
/** Codes of the Personer & grupper forms open that tab; the name form's opens Inställningar. */
const PEOPLE_CODES = ["grupp", "grupp-arkiv", "placering"];

export function foretagTab(flik: string | undefined, isAdmin: boolean, code: string | null | undefined): ForetagTab {
  if (flik && (TABS as string[]).includes(flik)) return flik === "installningar" && !isAdmin ? "moten" : (flik as ForetagTab);
  if (code && PEOPLE_CODES.includes(code)) return "personer";
  if (code === "namn" && isAdmin) return "installningar";
  return "moten";
}

const tabHref = (orgId: string) => (tab: ForetagTab) => (tab === "moten" ? `/orgs/${orgId}` : `/orgs/${orgId}?flik=${tab}`);

/** The /orgs/<id> page of a Företag (0050): its own view, nothing of the förening page runs. */
export async function ForetagPage({ org, role, userId, flik, fel, klart }: { org: OrgRow; role: "admin" | "member"; userId: string; flik?: string; fel?: string; klart?: string }) {
  const db = await createSupabaseServerClient();
  const locale = await getLocale();
  const t = await getTranslations("org");
  const notice = orgNotice(fel, klart, locale);
  const isAdmin = role === "admin";
  const tab = foretagTab(flik, isAdmin, notice?.code);
  const [data, onboarding] = await Promise.all([
    loadForetagPage(db, org.id, userId, t("titleAnd")),
    // Kom igång (0073): admins see "Fortsätt konfigurera" on Möten until it's done or hidden.
    isAdmin && tab === "moten" ? loadOnboarding(db, org.id) : Promise.resolve(null),
  ]);
  // The Möten tab's Nästa möte card: the viewer's own running or just-ended meeting (a company runs
  // several at once), else Starta. From the meetings read above as the viewer (RLS).
  const now = new Date();
  const state = nextMeetingState({
    meetings: data.meetings.map((m) => ({ ...m, isTest: Boolean(m.is_test || data.meetingInfo[m.id]?.isTest) })),
    prepared: [],
    now,
    today: stockholmDay(now),
    canPrepare: false,
    onlyStartedBy: userId,
  });
  const about = state.kind === "ended" || state.kind === "live" ? data.meetings.find((m) => m.id === state.meetingId) : undefined;
  const info = about ? data.meetingInfo[about.id] : undefined;
  const hero = {
    state,
    meeting: about ? { id: about.id, title: info?.title ?? null, startedAt: about.started_at, endedAt: about.ended_at, decisions: info?.decisions ?? 0, tasks: info?.tasks ?? 0 } : null,
    summary: state.kind === "ended" ? await loadSummaryStatus(db, state.meetingId) : null,
  };
  return (
    <ForetagView
      org={{ id: org.id, name: org.name, logoUrl: logoUrl(org.id, org.logo_updated_at), logoAspect: org.logo_aspect ?? null, website_url: org.website_url ?? null }}
      isAdmin={isAdmin}
      userId={userId}
      tab={tab}
      tabHref={tabHref(org.id)}
      inviteUrl={`${appOrigin()}/join/${org.invite_code}`}
      notice={notice}
      data={data}
      hero={hero}
      komIgang={showCard(onboarding) ? <KomIgangCard orgId={org.id} kind="foretag" state={onboarding} onDismiss={dismissAction.bind(null, org.id, true)} /> : undefined}
      memorySettings={
        isAdmin && tab === "installningar" ? (
          <Suspense fallback={<Skeleton className="h-64 rounded-md" />}>
            <OrgMemorySlot orgId={org.id} />
          </Suspense>
        ) : undefined
      }
      detailsSettings={
        isAdmin ? (
          <CompanyDetailsForm
            org={{ id: org.id, name: org.name, logoUpdatedAt: org.logo_updated_at ?? null, logoAspect: org.logo_aspect ?? null, profile: { about: org.about ?? null, website_url: org.website_url ?? null, facebook_url: org.facebook_url ?? null, instagram_url: org.instagram_url ?? null } }}
          />
        ) : undefined
      }
      actions={{
        setManager: setManagerAction,
        addPerson: addTreePersonAction,
        rename: renameForetagAction,
        rotateInvite: rotateInviteAction,
        setMemberRole: setMemberRoleAction,
        deleteOrg: deleteOrgAction,
        leaveOrg: leaveOrgAction,
      }}
    />
  );
}
