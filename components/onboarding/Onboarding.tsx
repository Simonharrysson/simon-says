"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button, ButtonLink } from "@/components/ui/button";
import { IconArrowRight, IconCheck, IconMic } from "@/components/ui/icons";
import { MeetingFolderSetting } from "@/components/settings/MeetingSettings";
import type { DriveAccountResult } from "@/components/onboarding/steps";
import type { DriveAccountView } from "@/lib/google/drive-account-rules";
import { useOrgDetails } from "@/components/settings/OrgDetails";
import { OrgBoard } from "@/components/views/OrgBoard";
import { CalendarResultBanner, ConnectCalendarButton } from "@/components/calendar/CalendarConnect";
import { requestCalendarAccess } from "@/app/(app)/calendar-actions";
import type { CalendarResult } from "@/lib/calendar/events";
import { finishGuide, markStep, peopleWord, stepIdsFor, stepNumber, titleCopy, type GuideContext, type OnboardingKind, type OnboardingState, type StepId } from "@/lib/onboarding/steps";
import type { OrgProfile } from "@/lib/orgs/profile";
import { settingsHref, type SettingsSectionId } from "@/lib/orgs/tabs";
import type { BoardRow } from "@/lib/people/board";
import type { InviteRow } from "@/lib/invites/rules";
import { stepAction } from "@/app/(app)/orgs/[id]/kom-igang/actions";
import { OnboardingShell, StepFooter, type ShellStep } from "./OnboardingShell";
import { DocPlaceTiles } from "./DocPlaceTiles";
import { NoDriveStart } from "./NoDriveStart";
import { SaveState } from "@/components/settings/SaveState";
import { useDocPlace } from "@/components/settings/useDocPlace";
import type { DocMode } from "@/lib/orgs/doc-mode";
import { ProtocolUpload } from "@/components/views/ProtocolUpload";

import { AutoDocs, DoneStep, HistoryStep, LogoStep } from "./steps";

// Kom igång (todo #5; one guide for every org since 0073), the container: one step at a time, each
// skippable, progress saved on every Fortsätt / Hoppa över (org_onboarding) and kept in the URL
// (?steg=n), so it can be left and resumed from the org page's card. Klar on the last step finishes
// the guide (the card goes away; what was skipped stays in Inställningar).
//
// What the org is (förening, företag, annat) is asked once, on the create form; the guide follows
// the org's kind and any preset it chose before (lib/orgs/modules.ts).
//
// A checklist, not a second editor: each step renders the very component its setting lives in
// (Föreningen's editor, the board list, the people tree, the meeting folder, Konto's calendar),
// and a done step says where that setting lives from now on. A step is klart only when its thing
// is done (the server checks, stepOutcome); otherwise it is "hoppades över".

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
  /** The admin's Google name: prefills their own unnamed board row. */
  myName?: string | null;
  /** Invites sent by e-mail (0038) and the name the e-mail says invites. */
  invites: InviteRow[];
  inviterName: string;
  pickerEnabled: boolean;
  /** 0070: the förening's own Drive account (admins), and `?drivekonto=` after connecting. */
  driveAccount?: DriveAccountView | null;
  driveResult?: DriveAccountResult | null;
  stuckShares?: number;
  /** The förening's saved default format's name (null: none yet; finishing the guide sets Veckomöte). */
  formatName?: string | null;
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
  const [stepError, setStepError] = useState<string | null>(null);
  // The documents' place (0074), one state for the tiles, the heading and the later steps: a tile
  // saves the mode at once; Ladda upp needs no Drive at all.
  const docPlace = useDocPlace(p.org.id, p.org.docMode ?? "drive");
  const upload = docPlace.place === "upload";
  const [history, setHistory] = useState(p.historyCount);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const details = useOrgDetails(p.org);
  // The org's kind and the preset it chose before (asked on the create form since 2026-11-29).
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

  const finish = async (s: StepId, how: "done" | "skipped") => {
    setBusy(true);
    setStepError(null);
    // The last step's Klar finishes the guide (the org page's card goes away).
    const last = nextOf(s) === "klart";
    const r = await stepAction(orgId, s, how, { finish: last }).catch(() => null);
    setBusy(false);
    // Not saved: say so and stay on the step (its progress would otherwise be lost).
    if (!r?.ok) return setStepError(r?.message ?? t("offline"));
    // The server's word: "done" only when the step's thing is (else it was recorded as skipped).
    setState((cur) => {
      const marked = markStep(cur, s, r.how, new Date().toISOString(), ctx);
      return last ? finishGuide(marked, new Date().toISOString()) : marked;
    });
    go(nextOf(s));
  };

  const onGo = (s: StepId) => go(s, step === "klart" || ids.indexOf(s) < ids.indexOf(step) ? "back" : "forward");

  const editHref = (s: StepId): string | null => {
    if (s === "protokoll") return `/orgs/${orgId}/protokoll`;
    if (s === "kalender") return "/installningar#kalender";
    if (s === "ai") return "/installningar#ai";
    if (company) return s === "personer" ? `${orgHref}?flik=personer` : s === "namn" ? `${orgHref}?flik=installningar` : null;
    const section = STEP_SECTION[s];
    return section ? settingsHref(orgId, section) : null;
  };
  // A step done before says where its setting lives now: the same editor, elsewhere.
  const doneNote = (() => {
    if (step === "klart" || !state.done.includes(step)) return undefined;
    const href = editHref(step);
    if (!href) return undefined;
    const link = (chunks: ReactNode) => <a href={href}>{chunks}</a>;
    if (step === "protokoll") return t.rich("shell.importNote", { link });
    const at = step === "kalender" ? t("places.konto") : step === "ai" ? t("places.ai") : company ? (step === "personer" ? t("places.personer") : t("places.installningar")) : null;
    if (at) return t.rich("shell.doneNoteAt", { place: at, link });
    return t.rich("shell.doneNote", { section: sections(STEP_SECTION[step] ?? "foreningen"), link });
  })();

  // Without Google Docs the first meeting is started, not prepared (Förbered möte needs Drive).
  const titleId = step === "klart" && upload ? "klartForetag" : titleCopy(step === "klart" ? "klart" : step, ctx);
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
        <OnboardingShell {...shell} footer={footer("styrelsen", () => finish("styrelsen", "done"))}>
          <OrgBoard orgId={orgId} orgName={shell.orgName} rows={p.board} inviteUrl={p.inviteUrl} myEmail={p.myEmail} myName={p.myName} invites={p.invites} inviterName={p.inviterName} team={team} />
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
        <OnboardingShell {...shell} footer={footer("kalender", () => finish("kalender", "done"))}>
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
        <OnboardingShell {...shell} footer={footer("mapp", () => finish("mapp", "done"))}>
          {company ? (
            // A Företag's Docs go in the starter's own folder, never a shared one (it would step around
            // who may see the meeting, spec 2026-11-27): Google Drive explains, there is nothing to pick.
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-2">
                <DocPlaceTiles value={docPlace.place} onChange={docPlace.choose} uploadEnabled label={t("place.label")} />
                <SaveState status={docPlace.status} />
              </div>
              {upload ? (
                <div key="upload" className={docPlace.moved ? "animate-step-in" : undefined}>
                  <NoDriveStart />
                </div>
              ) : (
                <AutoDocs key="drive" className={docPlace.moved ? "animate-step-in" : undefined} title={t("folder.autoTitle")} text={t("place.ownText", { org: shell.orgName })} />
              )}
            </div>
          ) : (
            <MeetingFolderSetting
              orgId={orgId}
              orgName={shell.orgName}
              folderName={p.org.folderName}
              folderSet={p.org.folderSet}
              pickerEnabled={p.pickerEnabled}
              driveAccount={p.driveAccount ?? null}
              driveResult={p.driveResult ?? null}
              stuckShares={p.stuckShares ?? 0}
              from="kom-igang"
              team={team}
              docMode={p.org.docMode ?? "drive"}
              docPlace={docPlace}
              uploadPanel={<NoDriveStart />}
            />
          )}
        </OnboardingShell>
      );
    case "protokoll":
      return (
        <OnboardingShell {...shell} footer={footer("protokoll", () => finish("protokoll", "done"))}>
          <HistoryStep
            importHref={`/orgs/${orgId}/protokoll`}
            historyCount={history}
            upload={upload ? <ProtocolUpload orgId={orgId} onDone={(r) => setHistory((n) => n + (r?.imported ?? 0))} /> : undefined}
          />
        </OnboardingShell>
      );
    default: {
      // Without Google Docs (Ladda upp) or in a Företag the first meeting is started; a förening
      // with Docs prepares it (Förbered möte writes the agenda Doc).
      const starts = company || upload;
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
              <>
                {starts ? (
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
            }
            extras={
              <>
                {/* The old "Så brukar ni ha möten" step, as one optional line (a förening with Docs). */}
                {p.formatName !== undefined && !upload && (
                  <li>
                    {t.rich("finish.format", {
                      format: p.formatName ?? t("finish.weekly"),
                      link: (chunks) => <a href={settingsHref(orgId, "moten")}>{chunks}</a>,
                    })}
                  </li>
                )}
                {/* Koppla din AI is per person: a quiet link, not a step. */}
                <li>{t.rich("finish.ai", { link: (chunks) => <a href="/installningar#ai">{chunks}</a> })}</li>
              </>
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
}
