"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button, ButtonLink } from "@/components/ui/button";
import { IconArrowRight, IconMic } from "@/components/ui/icons";
import { MeetingFolderDetails } from "@/components/settings/MeetingSettings";
import type { DriveAccountResult } from "@/components/onboarding/steps";
import type { DriveAccountView } from "@/lib/google/drive-account-rules";
import { useOrgDetails } from "@/components/settings/OrgDetails";
import { OrgBoard } from "@/components/views/OrgBoard";
import { requestCalendarAccess } from "@/app/(app)/calendar-actions";
import type { CalendarResult } from "@/lib/calendar/events";
import { finishGuide, markStep, peopleWord, stepIdsFor, stepNumber, titleCopy, type GuideContext, type OnboardingKind, type OnboardingState, type StepId } from "@/lib/onboarding/steps";
import type { OrgProfile } from "@/lib/orgs/profile";
import { settingsHref, type SettingsSectionId } from "@/lib/orgs/tabs";
import type { BoardRow } from "@/lib/people/board";
import type { InviteRow } from "@/lib/invites/rules";
import { stepAction } from "@/app/(app)/orgs/[id]/kom-igang/actions";
import { OnboardingShell, StepFooter, type ShellStep } from "./OnboardingShell";
import type { DocPlace } from "./DocPlaceTiles";
import { NoDriveStart } from "./NoDriveStart";
import { CalendarMomentStep, DocPlaceMomentStep, type PlaceMoment } from "./ConnectSteps";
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
    /** The org uses the tree: an import starts on "Bara jag" (0082). */
    tree?: boolean;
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
  /**
   * The admin's Google Calendar (Konto → Kalender), `?kalender=` after connecting, and how many
   * meetings the next seven days hold (a count only; null when it can't be read).
   */
  calendar?: { connected: boolean; result?: CalendarResult; weekCount?: Promise<number | null> | null };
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
  // Picking a tile is the step's moment: once the server has saved it, the tile gets its check and
  // the step is klart (the rail's part springs to done). A step done before shows it calmly.
  const lastPick = useRef<DocPlace | null>(null);
  const [placeMoment, setPlaceMoment] = useState<PlaceMoment | null>(() => (p.state.done.includes("mapp") ? { place: p.org.docMode === "simon_says" ? "upload" : "drive", drawn: false } : null));
  const docPlace = useDocPlace(p.org.id, p.org.docMode ?? "drive", {
    onSaved: (place) => {
      if (lastPick.current !== place) return;
      lastPick.current = null;
      setPlaceMoment({ place, drawn: true });
      void markDone("mapp");
    },
  });
  const pickPlace = (place: DocPlace) => {
    if (place === "onedrive") return;
    lastPick.current = place;
    docPlace.choose(place);
  };
  const upload = docPlace.place === "upload";
  // Back from Google's calendar consent, connected: the calendar's moment plays once (not again on
  // a later visit to the step, nor on a reload: the result leaves the URL).
  const [celebrateCalendar, setCelebrateCalendar] = useState(() => p.initialStep === "kalender" && p.calendar?.result === "ok" && Boolean(p.calendar?.connected) && !p.state.done.includes("kalender"));
  const [calendarResult, setCalendarResult] = useState(p.calendar?.result);
  // A step done right here keeps its moment's line and no "where it lives" note (nothing moves).
  const [justDone, setJustDone] = useState<StepId | null>(celebrateCalendar ? "kalender" : null);
  // The count as the page first gave it: a refresh never swaps the line (or announces it twice).
  const [weekCount] = useState(p.calendar?.weekCount);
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
    if (to !== step) {
      setCelebrateCalendar(false);
      setCalendarResult(undefined);
      setJustDone(null);
    }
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

  /**
   * The step's thing just got done (connected, saved): record it at once, so the rail shows it
   * without waiting for Fortsätt. The server decides (stepOutcome); a failure stays quiet (Fortsätt
   * records it again).
   */
  async function markDone(s: StepId) {
    // Done before (a tile picked again): its note stays where it is.
    if (!state.done.includes(s)) setJustDone(s);
    const r = await stepAction(orgId, s, "done").catch(() => null);
    if (r?.ok && r.how === "done") setState((cur) => markStep(cur, s, "done", new Date().toISOString(), ctx));
  }

  useEffect(() => {
    if (!celebrateCalendar) return;
    const strip = () => {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete("kalender");
        // A reload opens this step again, calmly (not the next one the guide would resume at).
        url.searchParams.set("steg", String(stepNumber("kalender", ctx)));
        window.history.replaceState(window.history.state, "", url);
      } catch {
        /* the URL is a convenience */
      }
    };
    strip();
    // Again once the step is saved: the server action's answer can put the router's URL back.
    void markDone("kalender").finally(strip);
    // Once, on the load that came back from Google.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    if (step === "klart" || !state.done.includes(step) || justDone === step) return undefined;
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
      return (
        <OnboardingShell {...shell} footer={footer("kalender", () => finish("kalender", "done"))}>
          <CalendarMomentStep
            connected={connected}
            celebrate={celebrateCalendar}
            result={calendarResult}
            weekCount={weekCount}
            action={requestCalendarAccess}
            back={`/orgs/${orgId}/kom-igang`}
            extra={!company && <p className="max-w-[34rem] text-sm text-ink-3">{t.rich("calendar.orgCalendar", { link: (chunks) => <a href={settingsHref(orgId, "moten")}>{chunks}</a> })}</p>}
          />
        </OnboardingShell>
      );
    }
    case "mapp": {
      const account = p.driveAccount ?? null;
      // "Hur funkar det?" opens by itself when something there needs to be seen.
      const howOpen = !upload && !company && Boolean(p.driveResult || p.org.folderSet || (account && (!account.folderPicked || account.lost || account.replaced)) || (p.stuckShares ?? 0) > 0);
      return (
        <OnboardingShell {...shell} footer={footer("mapp", () => finish("mapp", "done"))}>
          <DocPlaceMomentStep
            value={docPlace.place}
            onPick={pickPlace}
            status={docPlace.status}
            moment={placeMoment}
            folderName={!company && p.org.folderSet ? (p.org.folderName ?? null) : null}
            label={t("place.label")}
            howOpen={howOpen}
            how={
              upload ? (
                <NoDriveStart />
              ) : company ? (
                // A Företag's Docs go in the starter's own folder, never a shared one (it would step
                // around who may see the meeting, spec 2026-11-27): nothing to pick.
                <AutoDocs title={t("folder.autoTitle")} text={t("place.ownText", { org: shell.orgName })} />
              ) : (
                <MeetingFolderDetails
                  orgId={orgId}
                  orgName={shell.orgName}
                  folderName={p.org.folderName}
                  folderSet={p.org.folderSet}
                  pickerEnabled={p.pickerEnabled}
                  driveAccount={account}
                  driveResult={p.driveResult ?? null}
                  stuckShares={p.stuckShares ?? 0}
                  from="kom-igang"
                  team={team}
                />
              )
            }
          />
        </OnboardingShell>
      );
    }
    case "protokoll":
      return (
        <OnboardingShell {...shell} footer={footer("protokoll", () => finish("protokoll", "done"))}>
          <HistoryStep
            importHref={`/orgs/${orgId}/protokoll`}
            historyCount={history}
            upload={upload ? <ProtocolUpload orgId={orgId} tree={Boolean(p.org.tree)} onDone={(r) => setHistory((n) => n + (r?.imported ?? 0))} /> : undefined}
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
