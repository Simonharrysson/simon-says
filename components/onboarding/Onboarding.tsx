"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button, ButtonLink } from "@/components/ui/button";
import { IconArrowRight, IconCheck, IconExternal, IconMic, IconUsers } from "@/components/ui/icons";
import { MeetingFolderSetting, VoicesSetting } from "@/components/settings/MeetingSettings";
import type { DriveAccountResult } from "@/components/onboarding/steps";
import type { DriveAccountView } from "@/lib/google/drive-account-rules";
import { useOrgDetails } from "@/components/settings/OrgDetails";
import { OrgBoard } from "@/components/views/OrgBoard";
import { CalendarResultBanner, ConnectCalendarButton } from "@/components/calendar/CalendarConnect";
import { requestCalendarAccess } from "@/app/(app)/calendar-actions";
import type { CalendarResult } from "@/lib/calendar/events";
import { markStep, peopleWord, stepIdsFor, stepNumber, titleCopy, type GuideContext, type OnboardingKind, type OnboardingState, type StepId } from "@/lib/onboarding/steps";
import { presetOfKind, type OrgPreset } from "@/lib/orgs/modules";
import type { OrgProfile } from "@/lib/orgs/profile";
import { settingsHref, type SettingsSectionId } from "@/lib/orgs/tabs";
import type { BoardRow } from "@/lib/people/board";
import type { InviteRow } from "@/lib/invites/rules";
import { presetAction, stepAction } from "@/app/(app)/orgs/[id]/kom-igang/actions";
import { OnboardingShell, StepFooter, type ShellStep } from "./OnboardingShell";
import { ChoiceTiles, DocPlaceTiles, DriveMark } from "./DocPlaceTiles";
import { NoDriveStart } from "./NoDriveStart";
import { SaveState } from "@/components/settings/SaveState";
import { useDocPlace } from "@/components/settings/useDocPlace";
import type { DocMode } from "@/lib/orgs/doc-mode";
import { cn } from "@/lib/utils";

import { DoneStep, HistoryStep, LogoStep } from "./steps";

// Kom igång (todo #5; one guide for every org since 0073), the container: one step at a time, each
// skippable, progress saved on every Fortsätt / Hoppa över (org_onboarding) and kept in the URL
// (?steg=n), so it can be left and resumed from the org page's card.
//
// Step 1, "Vad är ni?", sets the preset (lib/orgs/modules.ts): which of the förening's steps show
// and the words ("styrelsen" or "teamet"). It never changes the org's kind or who sees what.
//
// A checklist, not a second editor: each step renders the very component its setting lives in
// (Föreningen's editor, the board list, the people tree, the meeting folder, the format card, the
// voices, Konto's calendar), and a done step says where that setting lives from now on.

/** Where a förening's steps live in Inställningar (Era tidigare möten: the import page). */
export const STEP_SECTION: Partial<Record<StepId, SettingsSectionId>> = {
  namn: "foreningen",
  styrelsen: "styrelsen",
  personer: "styrelsen",
  mapp: "moten",
  format: "moten",
  roster: "moten",
};

export interface OnboardingProps {
  org: {
    id: string;
    name: string;
    /** orgs.kind: a Företag (0050) or a förening. */
    kind?: OnboardingKind;
    logoUpdatedAt: string | null;
    iconOriginalAt?: string | null;
    iconCrop?: unknown;
    iconBg?: string | null;
    folderSet: boolean;
    folderName: string | null;
    profile?: Partial<OrgProfile>;
    /** 0074: where the documents live (Ladda upp: `simon_says`). */
    docMode?: DocMode;
  };
  initialStep: ShellStep;
  state: OnboardingState;
  board: BoardRow[];
  inviteUrl: string;
  myEmail: string | null;
  /** Invites sent by e-mail (0038) and the name the e-mail says invites. */
  invites: InviteRow[];
  inviterName: string;
  pickerEnabled: boolean;
  /** 0070: the förening's own Drive account (admins), and `?drivekonto=` after connecting. */
  driveAccount?: DriveAccountView | null;
  driveResult?: DriveAccountResult | null;
  stuckShares?: number;
  /** The format card (`FormatCard`), as on Inställningar → Möten (a förening). */
  formatCard: ReactNode;
  historyCount: number;
  /** "Vem rapporterar till vem": the people tree's list (a Företag) or Grupper (a förening, 0054). */
  peopleTree?: ReactNode;
  /** The admin's Google Calendar (Konto → Kalender) and `?kalender=` after connecting. */
  calendar?: { connected: boolean; result?: CalendarResult };
  /** Testmöte is open to this account (app admins). */
  canTestMeeting?: boolean;
}

// Each step's heading and lead: onboarding.titles.<copy id> in the catalogs.

export function Onboarding(p: OnboardingProps) {
  const t = useTranslations("onboarding");
  const sections = useTranslations("org.settings.sections");
  const router = useRouter();
  const orgId = p.org.id;
  const kind: OnboardingKind = p.org.kind ?? "forening";
  const company = kind === "foretag";
  const orgHref = `/orgs/${orgId}`;
  const [step, setStep] = useState<ShellStep>(p.initialStep);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [state, setState] = useState(p.state);
  const [busy, setBusy] = useState(false);
  const [formatError, setFormatError] = useState<string | null>(null);
  const [typeError, setTypeError] = useState<string | null>(null);
  const [stepError, setStepError] = useState<string | null>(null);
  const [preset, setPreset] = useState<OrgPreset>(p.state.preset ?? presetOfKind(kind));
  // The documents' place (0074): a tile saves the mode at once; Ladda upp needs no Drive at all.
  const docPlace = useDocPlace(p.org.id, p.org.docMode ?? "drive");
  const noDrive = (
    <NoDriveStart orgId={p.org.id} onContinue={() => void finish("mapp", "done")} />
  );
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const details = useOrgDetails(p.org);
  // The saved preset decides the list; on step 1 the tile being chosen already changes the words.
  const ctx: GuideContext = { kind, preset: state.preset ?? null };
  const ids = stepIdsFor(ctx);
  const team = peopleWord(ctx) === "teamet";

  const go = (to: ShellStep, dir: "forward" | "back" = "forward", within: GuideContext = ctx) => {
    setStepError(null);
    setDirection(dir);
    setStep(to);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("steg", to === "klart" ? "klart" : String(stepNumber(to, within)));
      url.searchParams.delete("kalender");
      url.searchParams.delete("drivekonto");
      // Keep the router's own history state: a bare null makes the app router treat the change as
      // a new navigation and refetch the page, which can swallow a form's redirect to Google.
      window.history.replaceState(window.history.state, "", url);
    } catch {
      /* the URL is a convenience */
    }
  };
  const nextOf = (s: StepId, list: StepId[] = ids): ShellStep => list[list.indexOf(s) + 1] ?? "klart";
  const prevOf = (s: StepId): StepId | null => ids[ids.indexOf(s) - 1] ?? null;

  const finish = async (s: StepId, how: "done" | "skipped", within: GuideContext = ctx) => {
    setBusy(true);
    setStepError(null);
    const r = await stepAction(orgId, s, how).catch(() => null);
    setBusy(false);
    // Not saved: say so and stay on the step (its progress would otherwise be lost).
    if (!r?.ok) return setStepError(r?.message ?? t("offline"));
    setState((cur) => markStep({ ...cur, preset: within.preset ?? cur.preset }, s, how, new Date().toISOString(), within));
    go(nextOf(s, stepIdsFor(within)), "forward", within);
  };

  const onGo = (s: StepId) => go(s, step === "klart" || ids.indexOf(s) < ids.indexOf(step) ? "back" : "forward");

  const editHref = (s: StepId): string | null => {
    if (s === "typ") return `/orgs/${orgId}/kom-igang?steg=1`;
    if (s === "protokoll") return `/orgs/${orgId}/protokoll`;
    if (s === "kalender") return "/installningar#kalender";
    if (s === "ai") return "/installningar#ai";
    if (company) return s === "personer" ? `${orgHref}?flik=personer` : s === "namn" ? `${orgHref}?flik=installningar` : null;
    const section = STEP_SECTION[s];
    return section ? settingsHref(orgId, section) : null;
  };
  // A step done before says where its setting lives now: the same editor, elsewhere.
  const doneNote = (() => {
    if (step === "klart" || step === "typ" || !state.done.includes(step)) return undefined;
    const href = editHref(step);
    if (!href) return undefined;
    const link = (chunks: ReactNode) => <a href={href}>{chunks}</a>;
    if (step === "protokoll") return t.rich("shell.importNote", { link });
    const at = step === "kalender" ? t("places.konto") : step === "ai" ? t("places.ai") : company ? (step === "personer" ? t("places.personer") : t("places.installningar")) : null;
    if (at) return t.rich("shell.doneNoteAt", { place: at, link });
    return t.rich("shell.doneNote", { section: sections(STEP_SECTION[step] ?? "foreningen"), link });
  })();

  const titleId = titleCopy(step === "klart" ? "klart" : step, step === "typ" ? { kind, preset } : ctx);
  const shell = {
    ctx,
    orgName: details.fields.orgName,
    orgHref,
    logoUrl: details.fields.logoUrl,
    step,
    done: state.done,
    skipped: state.skipped,
    onGo,
    direction,
    title: t(`titles.${titleId}.title`),
    lead: t(`titles.${titleId}.lead`),
    note: doneNote,
  };
  const back = step !== "klart" && prevOf(step) ? () => go(prevOf(step as StepId)!, "back") : undefined;
  const footer = (s: StepId, next: () => unknown, extra: { skippable?: boolean } = {}) => (
    <div className="flex flex-col gap-4">
      {stepError && (
        <Banner tone="danger" live>
          {stepError}
        </Banner>
      )}
      <StepFooter
      busy={busy}
      onBack={back}
      onSkip={extra.skippable === false ? undefined : () => finish(s, "skipped")}
      onNext={next}
      nextLabel={nextOf(s) === "klart" ? t("shell.finish") : undefined}
      />
    </div>
  );

  const startTest = async () => {
    setTesting(true);
    setTestError(null);
    try {
      const res = await fetch("/api/meetings/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orgId, mode: "new" }) });
      const json = (await res.json().catch(() => null)) as { meetingId?: string; message?: string } | null;
      if (res.ok && json?.meetingId) return router.push(`/meetings/${json.meetingId}`);
      setTestError(json?.message ?? t("finish.testFailed"));
    } catch {
      setTestError(t("offlineShort"));
    }
    setTesting(false);
  };

  switch (step) {
    case "typ":
      return (
        <OnboardingShell
          {...shell}
          footer={footer("typ", async () => {
            setBusy(true);
            setTypeError(null);
            const r = await presetAction(orgId, preset).catch(() => null);
            setBusy(false);
            if (!r?.ok) return setTypeError(r?.message ?? t("typ.saveFailed"));
            await finish("typ", "done", { kind, preset });
          })}
        >
          <div className="flex flex-col gap-4">
            <ChoiceTiles<OrgPreset>
              label={t("typ.label")}
              value={preset}
              onChange={setPreset}
              className="max-w-[36rem]"
              tiles={[
                { id: "forening", label: t("typ.forening"), text: t("typ.foreningText"), mark: <IconUsers size={30} /> },
                { id: "foretag", label: t("typ.foretag"), text: t("typ.foretagText"), mark: <CompanyMark /> },
                { id: "annat", label: t("typ.annat"), text: t("typ.annatText"), mark: <OtherMark /> },
              ]}
            />
            {company && <p className="max-w-[34rem] text-sm text-ink-3">{t("typ.companyNote")}</p>}
            {typeError && (
              <Banner tone="danger" live={false}>
                {typeError}
              </Banner>
            )}
          </div>
        </OnboardingShell>
      );
    case "namn":
      return (
        <OnboardingShell
          {...shell}
          footer={footer("namn", async () => {
            setBusy(true);
            const error = await details.save();
            setBusy(false);
            if (!error) await finish("namn", "done");
          })}
        >
          <LogoStep {...details.fields} team={team} {...(team ? { profileOpen: true, profileFields: ["website" as const] } : {})} />
        </OnboardingShell>
      );
    case "styrelsen":
      return (
        <OnboardingShell {...shell} footer={footer("styrelsen", () => finish("styrelsen", p.board.some((r) => r.personId) ? "done" : "skipped"))}>
          <OrgBoard orgId={orgId} orgName={shell.orgName} rows={p.board} inviteUrl={p.inviteUrl} myEmail={p.myEmail} invites={p.invites} inviterName={p.inviterName} team={team} />
        </OnboardingShell>
      );
    case "personer":
      return (
        <OnboardingShell {...shell} footer={footer("personer", () => finish("personer", "done"))}>
          <div className="flex flex-col gap-6">
            {!company && <p className="max-w-[34rem] text-sm text-ink-2">{t("people.groupsLead")}</p>}
            {p.peopleTree}
            {company && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-3">
                <ButtonLink href={`${orgHref}?flik=personer`} variant="secondary" size="sm" icon={<IconArrowRight size={16} />}>
                  {t("people.mapLink")}
                </ButtonLink>
                <span>{t("people.mapHint")}</span>
              </div>
            )}
          </div>
        </OnboardingShell>
      );
    case "kalender": {
      const connected = p.calendar?.connected ?? false;
      const reasons = company ? [t("calendar.whyGuests"), t("calendar.whyBrief"), t("calendar.whyMeetings")] : [t(team ? "calendar.whyTeam" : "calendar.whyForening"), t("calendar.whyMeetings")];
      return (
        <OnboardingShell {...shell} footer={footer("kalender", () => finish("kalender", connected ? "done" : "skipped"))}>
          <div className="flex flex-col gap-6">
            <CalendarResultBanner result={p.calendar?.result} />
            <div className="flex flex-col gap-3">
              <p className="text-sm font-medium">{t("calendar.why")}</p>
              <ul className="flex max-w-[34rem] flex-col gap-2 text-sm text-ink-2">
                {reasons.map((r) => (
                  <li key={r} className="flex items-start gap-2">
                    <IconCheck size={16} className="mt-0.5 flex-none text-ink-3" />
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            </div>
            {connected ? (
              <p className="flex items-center gap-2 text-sm text-green">
                <IconCheck size={18} /> {t("calendar.connected")}
              </p>
            ) : (
              <div>
                <ConnectCalendarButton action={requestCalendarAccess} back={`/orgs/${orgId}/kom-igang`} variant="primary" />
              </div>
            )}
            {!company && connected && (
              <p className="text-sm text-ink-3">{t.rich("calendar.orgCalendar", { link: (chunks) => <a href={settingsHref(orgId, "moten")}>{chunks}</a> })}</p>
            )}
          </div>
        </OnboardingShell>
      );
    }
    case "mapp":
      return (
        <OnboardingShell {...shell} footer={footer("mapp", () => finish("mapp", company || p.org.folderSet || docPlace.place === "upload" ? "done" : "skipped"))}>
          {company ? (
            // A Företag's Docs go in the starter's own folder, never a shared one (it would step around
            // who may see the meeting, spec 2026-11-27): Google Drive explains, there is nothing to pick.
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-2">
                <DocPlaceTiles value={docPlace.place} onChange={docPlace.choose} uploadEnabled label={t("place.label")} />
                <SaveState status={docPlace.status} />
              </div>
              {docPlace.place === "upload" ? (
                <div key="upload" className={docPlace.moved ? "animate-step-in" : undefined}>
                  {noDrive}
                </div>
              ) : (
              <div key="drive" className={cn("flex max-w-[34rem] items-start gap-4 rounded-lg bg-surface p-4 shadow-panel", docPlace.moved && "animate-step-in")}>
                <span className="grid size-11 flex-none place-items-center rounded-md bg-sunk">
                  <DriveMark size={24} />
                </span>
                <span className="flex flex-col gap-1">
                  <span className="font-medium">{t("place.ownTitle")}</span>
                  <span className="text-sm text-ink-2">{t("place.ownText")}</span>
                </span>
              </div>
              )}
            </div>
          ) : (
            <MeetingFolderSetting
              orgId={orgId}
              folderName={p.org.folderName}
              folderSet={p.org.folderSet}
              pickerEnabled={p.pickerEnabled}
              driveAccount={p.driveAccount ?? null}
              driveResult={p.driveResult ?? null}
              stuckShares={p.stuckShares ?? 0}
              from="kom-igang"
              team={team}
              docMode={p.org.docMode ?? "drive"}
              uploadPanel={noDrive}
            />
          )}
        </OnboardingShell>
      );
    case "format":
      return (
        <OnboardingShell
          {...shell}
          footer={footer("format", async () => {
            setFormatError(null);
            // Nothing chosen yet: the förening gets the Veckomöte the card shows as its start
            // (the route keeps any format already chosen, also one chosen in the card just now).
            setBusy(true);
            const res = await fetch(`/api/orgs/${orgId}/onboarding/formats`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ weekly: true }),
            }).catch(() => null);
            if (!res?.ok) {
              setBusy(false);
              const json = (await res?.json().catch(() => null)) as { message?: string } | null;
              return setFormatError(json?.message ?? t("weeklyFailed"));
            }
            await finish("format", "done");
          })}
        >
          {p.formatCard}
          {formatError && (
            <Banner tone="danger" live={false}>
              {formatError}
            </Banner>
          )}
        </OnboardingShell>
      );
    case "protokoll":
      return (
        <OnboardingShell {...shell} footer={footer("protokoll", () => finish("protokoll", p.historyCount > 0 ? "done" : "skipped"))}>
          <HistoryStep importHref={`/orgs/${orgId}/protokoll`} historyCount={p.historyCount} />
        </OnboardingShell>
      );
    case "roster":
      return (
        <OnboardingShell {...shell} footer={footer("roster", () => finish("roster", "done"))}>
          <VoicesSetting orgId={orgId} board={p.board} onBoard={() => go("styrelsen", "back")} />
        </OnboardingShell>
      );
    case "ai":
      return (
        <OnboardingShell {...shell} footer={footer("ai", () => finish("ai", "done"))}>
          <div className="flex flex-col items-start gap-4">
            <p className="max-w-[34rem] text-sm text-ink-2">{t("ai.text")}</p>
            <ButtonLink href="/installningar#ai" variant="secondary" icon={<IconExternal size={16} />}>
              {t("ai.open")}
            </ButtonLink>
          </div>
        </OnboardingShell>
      );
    default:
      return (
        <OnboardingShell {...shell}>
          <DoneStep
            ctx={ctx}
            done={state.done}
            skipped={state.skipped}
            prepareHref={`/orgs/${orgId}/forbered`}
            orgHref={orgHref}
            onGo={onGo}
            editHref={(s) => editHref(s) ?? orgHref}
            actions={
              company || p.canTestMeeting ? (
                <>
                  {company ? (
                    <ButtonLink href={`/meetings/ny/${orgId}`} variant="primary" size="lg" icon={<IconMic size={18} />}>
                      {t("finish.start")}
                    </ButtonLink>
                  ) : (
                    <ButtonLink href={`/orgs/${orgId}/forbered`} variant="primary" size="lg">
                      {t("done.prepare")}
                    </ButtonLink>
                  )}
                  {p.canTestMeeting && (
                    <Button variant="secondary" size="lg" onClick={startTest} loading={testing}>
                      {testing ? t("finish.testing") : t("finish.test")}
                    </Button>
                  )}
                  <ButtonLink href={orgHref} variant="ghost" size="lg">
                    {company ? t("finish.toOrg") : t("done.toOrg")}
                  </ButtonLink>
                </>
              ) : undefined
            }
          />
          {testError && (
            <Banner tone="danger" live={false}>
              {testError}
            </Banner>
          )}
        </OnboardingShell>
      );
  }
}

/** Företag: a building, in the icon set's line style. */
function CompanyMark() {
  return (
    <svg viewBox="0 0 24 24" width={30} height={30} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4.5 20.5v-14a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v14" />
      <path d="M14.5 10.5h3a2 2 0 0 1 2 2v8" />
      <path d="M3 20.5h18" />
      <path d="M8 8.5h3M8 12h3M8 15.5h3" />
    </svg>
  );
}

/** Annat: four squares (anything that meets). */
function OtherMark() {
  return (
    <svg viewBox="0 0 24 24" width={30} height={30} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6" />
    </svg>
  );
}
