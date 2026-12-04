"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { AppLink } from "@/components/ui/AppLink";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconPlus, IconTrash } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Panel } from "@/components/ui/Panel";
import { Presence, PresenceDiv, PresenceLi } from "@/components/motion/Presence";
import { formatDay } from "@/lib/dashboard/format";
import type { OrgGoalSuggestion } from "@/lib/dashboard/load";
import type { Overview } from "@/lib/dashboard/overview";
import type { Locale } from "@/lib/i18n/config";
import type { JobView } from "@/lib/history/progress";
import { cn } from "@/lib/utils";
import { HistoryImport, type ImportAccess, type ImportPhase, type ImportResult } from "./HistoryImport";
import { ProtocolUpload } from "./ProtocolUpload";
import type { GoalTier } from "@/lib/history/audience";

// The org's "Översikt" tab: first the customers (0086: a pointer to Kunder, or in an org without
// Kunder the same calm grid of subjects), then the goals (Mål) and the import of old notes.
// Goals are made by people (spec 2026-12-02 §7, 0095): admins add, edit, mark done and remove
// them. Simon Says only suggests a goal someone explicitly named in a meeting ("Förslag: … ·
// Lägg till · Inte nu"); nothing is added without a click, and no status is ever inferred.

export interface OverviewGoal {
  /** Absent only in a fresh editor row. */
  id?: string;
  title: string;
  why: string | null;
  /** An admin marked it done (0095). */
  doneAt?: string | null;
  /** The meeting whose suggestion it came from (0095). */
  fromMeetingId?: string | null;
}

export type GoalsPhase =
  | { phase: "idle" }
  /** A message after an import or a failed action. */
  | { phase: "error"; message: string; tone?: "warning" | "success" }
  /** The whole org's goals ('alla', 0095): everyone sees what is saved. */
  | { phase: "editor"; goals: OverviewGoal[] }
  /** "Läs in gamla protokoll" (todo #7). `consent`: back from Google's drive.readonly consent. */
  | { phase: "import"; initial?: ImportPhase; consent?: "ok" | "nej" | "fel" | "konto"; demoNow?: number }
  /** The same from files (PDF, Word, text; 0074): no Google account needed. */
  | { phase: "upload" };

export interface OverviewViewProps {
  orgId: string;
  isAdmin: boolean;
  overview: Overview;
  goals: OverviewGoal[];
  /** Admins: open goal suggestions from meetings they can see (0095). */
  suggestions?: OrgGoalSuggestion[];
  /** Imported old protocols (0032), shown under the goals. */
  historyCount?: number;
  /** The overview could not be read: a banner instead of the panels. */
  loadError?: boolean;
  /** /design only: the goals panel's starting phase. */
  initialGoalsPhase?: GoalsPhase;
  /** The protocol import (admins): the drive.readonly grant and the förening's meeting folder. */
  importAccess?: ImportAccess;
  /** For dates ("24 nov" vs "24 nov 2025"); /design passes a fixed one. */
  now?: Date;
  /** Admins: an import that is running, or finished and not yet closed (0036); shown in the goals card. */
  importJob?: JobView | null;
  /** "Ladda upp" (0074): the förening keeps no Google Docs, so old minutes come in as files. */
  docless?: boolean;
  /** The customers (0086): the Kunder pointer or the subjects grid; null: hidden. */
  customers?: ReactNode;
  /** The org uses the tree: an import starts on "Bara jag" (0082). */
  tree?: boolean;
  /** Admins: an older narrower set they see instead of 'alla' elsewhere (0082, from imports), read-only. */
  narrowGoals?: { tier: GoalTier; goals: OverviewGoal[] };
}

const MAX_GOALS = 5;

export function OverviewView({ orgId, isAdmin, goals, suggestions = [], historyCount = 0, loadError, initialGoalsPhase, importAccess, importJob, docless = false, tree = false, narrowGoals, customers, now = new Date() }: OverviewViewProps) {
  const t = useTranslations("overview");
  if (loadError) {
    return (
      <Banner tone="danger" title={t("loadErrorTitle")} live={false}>
        {t("loadErrorText")}
      </Banner>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      {customers}
      <GoalsPanel orgId={orgId} isAdmin={isAdmin} goals={goals} suggestions={isAdmin ? suggestions : []} historyCount={historyCount} initial={initialGoalsPhase ?? (isAdmin && importJob ? { phase: "import", initial: { phase: "job", job: importJob } } : undefined)} importAccess={importAccess} docless={docless} tree={tree} narrowGoals={isAdmin ? narrowGoals : undefined} now={now} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Goals

function GoalsPanel({
  orgId,
  isAdmin,
  goals,
  suggestions,
  historyCount,
  initial,
  importAccess = { driveReadonly: false, email: null, meetingFolder: null },
  docless = false,
  tree = false,
  narrowGoals,
  now,
}: {
  orgId: string;
  isAdmin: boolean;
  goals: OverviewGoal[];
  suggestions: OrgGoalSuggestion[];
  historyCount: number;
  initial?: GoalsPhase;
  importAccess?: ImportAccess;
  docless?: boolean;
  tree?: boolean;
  narrowGoals?: { tier: GoalTier; goals: OverviewGoal[] };
  now: Date;
}) {
  const t = useTranslations("overview");
  const common = useTranslations("common");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const [clearing, setClearing] = useState<"idle" | "confirm" | "busy">("idle");
  const [view, setView] = useState<GoalsPhase>(initial ?? { phase: "idle" });
  const changeRef = useRef<HTMLButtonElement>(null);
  const wasEditor = useRef(false);
  // Back from the editor: focus returns to the button that opened it.
  useEffect(() => {
    if (view.phase === "editor") wasEditor.current = true;
    else if (wasEditor.current) {
      wasEditor.current = false;
      changeRef.current?.focus();
    }
  }, [view.phase]);

  // An import ends with what it read; the goals stay the people's (no proposal).
  const imported = (r: ImportResult) => {
    router.refresh();
    const parts = [
      r.imported ? t("importedCount", { count: r.imported }) : "",
      r.failed ? t("failedCount", { count: r.failed }) : "",
      r.stopped ?? "",
    ].filter(Boolean);
    setView({ phase: "error", message: parts.join(" ") || t("noneImported"), ...(r.imported ? { tone: "success" as const } : {}) });
  };

  const clearHistory = async () => {
    setClearing("busy");
    try {
      const res = await fetch(`/api/orgs/${orgId}/history`, { method: "DELETE" });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setView({ phase: "error", message: json?.message ?? t("clearFailed") });
      }
      router.refresh();
    } catch {
      setView({ phase: "error", message: t("offline") });
    } finally {
      setClearing("idle");
    }
  };

  const openEditor = (add: boolean) =>
    setView({ phase: "editor", goals: add ? [...goals, { title: "", why: null }] : goals });
  const editing = view.phase === "editor" || view.phase === "import" || view.phase === "upload";
  return (
    <Panel
      title={t("goalsTitle")}
      titleId="goals-title"
      actions={
        isAdmin && !editing ? (
          <div className="flex flex-wrap gap-2">
            {goals.length > 0 && (
              <Button ref={changeRef} variant="ghost" size="sm" onClick={() => openEditor(false)}>
                {t("change")}
              </Button>
            )}
            {/* Old minutes: from Drive, or as files (the only way without Drive, 0074). */}
            <Button variant="ghost" size="sm" onClick={() => setView({ phase: docless ? "upload" : "import" })}>
              {t("importOld")}
            </Button>
            {!docless && (
              <Button variant="ghost" size="sm" onClick={() => setView({ phase: "upload" })}>
                {t("uploadFiles")}
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <p className="-mt-2 mb-4 max-w-[68ch] text-sm text-ink-3">{t("intro")}</p>
      {view.phase === "upload" ? (
        <ProtocolUpload
          orgId={orgId}
          tree={tree}
          onDone={imported}
          onCancel={() => {
            router.refresh();
            setView({ phase: "idle" });
          }}
        />
      ) : view.phase === "import" ? (
        <HistoryImport
          orgId={orgId}
          tree={tree}
          access={importAccess}
          consent={view.consent}
          initial={view.initial}
          demoNow={view.demoNow}
          onDone={imported}
          // A batch import from before this change may hold a stored proposal: it is not opened
          // (goals are made by people); the import itself is done.
          onProposal={(_proposal, notice) => {
            router.refresh();
            setView({ phase: "error", message: notice || t("noneImported"), tone: "success" });
          }}
          onCancel={() => {
            router.refresh();
            setView({ phase: "idle" });
          }}
        />
      ) : view.phase === "editor" ? (
        <GoalsEditor
          orgId={orgId}
          initial={view.goals}
          onCancel={() => setView({ phase: "idle" })}
          onSaved={() => setView({ phase: "idle" })}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {view.phase === "error" && <Banner tone={view.tone ?? "danger"}>{view.message}</Banner>}
          {isAdmin && <GoalSuggestions orgId={orgId} suggestions={suggestions} full={goals.length >= MAX_GOALS} now={now} locale={locale} />}
          {goals.length > 0 ? (
            <GoalList orgId={orgId} goals={goals} isAdmin={isAdmin} now={now} locale={locale} />
          ) : (
            <EmptyState title={t("noGoalsTitle")}>
              <p>{isAdmin ? t("noGoalsAdmin") : t("noGoalsMember")}</p>
            </EmptyState>
          )}
          {isAdmin && goals.length < MAX_GOALS && (
            <div>
              <Button variant="ghost" size="sm" icon={<IconPlus size={16} />} onClick={() => openEditor(true)}>
                {t("addGoal")}
              </Button>
            </div>
          )}
          {narrowGoals && narrowGoals.goals.length > 0 && (
            <div className="flex flex-col gap-1 border-t border-line pt-4 text-sm">
              <h3 className="font-medium text-ink-2">{narrowGoals.tier === "admins" ? t("narrowAdmins") : t("narrowMine")}</h3>
              <ul className="flex flex-col gap-0.5 text-ink-3">
                {narrowGoals.goals.map((g, i) => (
                  <li key={`${i}-${g.title}`} className="wrap-anywhere">
                    {g.title}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {historyCount > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-ink-3">
              <span>{t("historyBasis", { count: historyCount })}</span>
              {isAdmin &&
                (clearing === "idle" ? (
                  <Button variant="ghost" size="sm" onClick={() => setClearing("confirm")}>
                    {t("removeThem")}
                  </Button>
                ) : (
                  <>
                    <span>{t("removeAllConfirm")}</span>
                    <Button variant="danger-ghost" size="sm" loading={clearing === "busy"} onClick={clearHistory}>
                      {t("remove")}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={clearing === "busy"} onClick={() => setClearing("idle")}>
                      {common("cancel")}
                    </Button>
                  </>
                ))}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

/**
 * The goals, in their order. Admins tick a goal done (and back); everyone sees "Klar 3 dec" on a
 * done one. Only what a person set: no progress, no status of Simon Says' own.
 */
function GoalList({ orgId, goals, isAdmin, now, locale }: { orgId: string; goals: OverviewGoal[]; isAdmin: boolean; now: Date; locale: Locale }) {
  const t = useTranslations("overview");
  const router = useRouter();
  const uid = useId();
  // Optimistic: the tick shows at once; a failure puts it back and says so.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  // Fresh goals from the server (router.refresh): they say what is done now.
  useEffect(() => setPending({}), [goals]);

  const toggle = async (g: OverviewGoal, done: boolean) => {
    if (!g.id) return;
    const id = g.id;
    setMessage(null);
    setPending((p) => ({ ...p, [id]: done }));
    try {
      const res = await fetch(`/api/orgs/${orgId}/goals/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ done }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setMessage(json?.message ?? t("saveFailed"));
        setPending((p) => {
          const { [id]: _, ...rest } = p;
          return rest;
        });
        return;
      }
      router.refresh();
    } catch {
      setMessage(t("offline"));
      setPending((p) => {
        const { [id]: _, ...rest } = p;
        return rest;
      });
    }
  };

  return (
    <>
      {message && <Banner tone="danger">{message}</Banner>}
      <ol className="flex flex-col" aria-labelledby="goals-title">
        <Presence>
          {goals.map((g, i) => {
            const done = g.id && g.id in pending ? pending[g.id] : Boolean(g.doneAt);
            const boxId = `${uid}-done-${i}`;
            return (
              <PresenceLi key={g.id ?? `${i}-${g.title}`} data-enter-item>
                <div className="flex gap-3 border-t border-line py-3 [li:first-child>&]:border-t-0 [li:first-child>&]:pt-0">
                  {isAdmin && g.id ? (
                    // The checkbox's touch target is the whole 44px square around it.
                    <label htmlFor={boxId} className="-m-3 flex size-11 flex-none cursor-pointer items-start justify-center p-3">
                      <Checkbox id={boxId} checked={done} aria-label={t("markDone", { title: g.title })} onCheckedChange={(on) => toggle(g, on === true)} />
                    </label>
                  ) : (
                    <span className="w-5 flex-none text-right text-ink-3 tabular-nums">{i + 1}.</span>
                  )}
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={cn("font-medium wrap-anywhere transition-colors duration-120", done && "text-ink-3 line-through")}>{g.title}</span>
                    {g.why && <span className="text-sm text-ink-3">{g.why}</span>}
                    {(done || g.fromMeetingId) && (
                      <span className="text-sm text-ink-3">
                        {done && <span className="font-medium text-green">{g.doneAt && !(g.id && g.id in pending) ? t("doneOn", { date: formatDay(g.doneAt, now, locale) }) : t("done")}</span>}
                        {done && g.fromMeetingId && " · "}
                        {g.fromMeetingId && (
                          <AppLink href={`/orgs/${orgId}/mote/${g.fromMeetingId}`} className="underline-offset-2 hover:underline">
                            {t("fromMeeting")}
                          </AppLink>
                        )}
                      </span>
                    )}
                  </span>
                </div>
              </PresenceLi>
            );
          })}
        </Presence>
      </ol>
    </>
  );
}

/**
 * Goals someone explicitly named in a meeting (0095): "Förslag: … · Lägg till · Inte nu", on a
 * tint (never a frame inside the card). Nothing is added without the click; a decided one closes out.
 */
function GoalSuggestions({ orgId, suggestions, full, now, locale }: { orgId: string; suggestions: OrgGoalSuggestion[]; full: boolean; now: Date; locale: Locale }) {
  const t = useTranslations("overview");
  const router = useRouter();
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const shown = suggestions.filter((s) => !gone.has(s.id));

  const decide = async (s: OrgGoalSuggestion, action: "add" | "dismiss") => {
    setBusy(`${s.id}:${action}`);
    setMessage(null);
    try {
      const res = await fetch(`/api/orgs/${orgId}/goals/suggestions/${s.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setMessage(json?.message ?? t("saveFailed"));
        return;
      }
      setGone((g) => new Set(g).add(s.id));
      router.refresh();
    } catch {
      setMessage(t("offline"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {message && <Banner tone={full ? "warning" : "danger"}>{message}</Banner>}
      <Presence>
        {shown.length > 0 && (
          <PresenceDiv key="suggestions" data-enter-item>
            <ul className="flex flex-col rounded-lg bg-sunk/60 px-4" aria-label={t("suggestionsLabel")}>
              <Presence>
                {shown.map((s) => (
                  <PresenceLi key={s.id}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line py-3 [li:first-child>&]:border-t-0">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="wrap-anywhere">
                          <span className="text-ink-3">{t("suggestion")}</span> <span className="font-medium">{s.title}</span>
                        </span>
                        {s.quote && <q className="text-sm text-ink-3 italic wrap-anywhere">{s.quote}</q>}
                        <AppLink href={`/orgs/${orgId}/mote/${s.meetingId}`} className="self-start text-sm text-ink-3 underline-offset-2 hover:underline">
                          {s.meetingAt ? t("suggestionFrom", { date: formatDay(s.meetingAt, now, locale) }) : t("fromMeeting")}
                        </AppLink>
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-ink-3">{t("suggestionSeenBy")}</span>
                        <Button variant="secondary" size="sm" loading={busy === `${s.id}:add`} disabled={busy !== null} onClick={() => decide(s, "add")}>
                          {t("suggestionAdd")}
                        </Button>
                        <Button variant="ghost" size="sm" loading={busy === `${s.id}:dismiss`} disabled={busy !== null} onClick={() => decide(s, "dismiss")}>
                          {t("suggestionDismiss")}
                        </Button>
                      </span>
                    </div>
                  </PresenceLi>
                ))}
              </Presence>
            </ul>
          </PresenceDiv>
        )}
      </Presence>
    </>
  );
}

function GoalsEditor({
  orgId,
  initial,
  onCancel,
  onSaved,
}: {
  orgId: string;
  initial: OverviewGoal[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("overview");
  const common = useTranslations("common");
  const router = useRouter();
  const uid = useId();
  const [goals, setGoals] = useState(() => initial.map((g) => ({ title: g.title, why: g.why ?? "" })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const titleId = (i: number) => `${uid}-goal-${i}`;
  const focusSoon = (id: string) => setTimeout(() => document.getElementById(id)?.focus(), 0);
  // Opened with a fresh row ("Lägg till mål"): straight into it.
  useEffect(() => {
    const last = initial.length - 1;
    if (last >= 0 && !initial[last].title) focusSoon(titleId(last));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const set = (i: number, patch: Partial<{ title: string; why: string }>) => setGoals((gs) => gs.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const remove = (i: number) => {
    setGoals((gs) => gs.filter((_, j) => j !== i));
    focusSoon(goals.length > 1 ? titleId(Math.max(0, Math.min(i, goals.length - 2))) : `${uid}-add`);
  };
  const add = () => {
    setGoals((gs) => [...gs, { title: "", why: "" }]);
    focusSoon(titleId(goals.length));
  };
  const empty = goals.some((g) => !g.title.trim());

  const save = async () => {
    if (empty) {
      setMessage(t("goalNeedsTitle"));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/orgs/${orgId}/goals`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goals: goals.map((g) => ({ title: g.title, why: g.why || null })) }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { message?: string } | null;
        setMessage(json?.message ?? t("saveFailed"));
        return;
      }
      router.refresh();
      onSaved();
    } catch {
      setMessage(t("offline"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-3">{t("editorIntro", { max: MAX_GOALS })}</p>
      <ol className="flex flex-col">
        {goals.map((g, i) => (
          <li key={i} className="flex items-start gap-3 border-t border-line py-4 first:border-t-0 first:pt-0">
            <span className="w-5 flex-none pt-2.5 text-right text-ink-3 tabular-nums">{i + 1}.</span>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Label htmlFor={titleId(i)} className="sr-only">
                {t("goalN", { n: i + 1 })}
              </Label>
              <Input id={titleId(i)} value={g.title} maxLength={80} placeholder={t("goalPlaceholder")} onChange={(e) => set(i, { title: e.target.value })} />
              <Label htmlFor={`${titleId(i)}-why`} className="sr-only">
                {t("whyN", { n: i + 1 })}
              </Label>
              <Input
                id={`${titleId(i)}-why`}
                value={g.why}
                maxLength={240}
                placeholder={t("whyPlaceholder")}
                className="text-sm"
                onChange={(e) => set(i, { why: e.target.value })}
              />
            </div>
            <Button variant="danger-ghost" size="sm" iconOnly icon={<IconTrash size={18} />} onClick={() => remove(i)}>
              {t("removeGoal", { n: i + 1 })}
            </Button>
          </li>
        ))}
      </ol>
      {goals.length < MAX_GOALS && (
        <div>
          <Button id={`${uid}-add`} variant="ghost" size="sm" icon={<IconPlus size={16} />} onClick={add}>
            {t("addGoal")}
          </Button>
        </div>
      )}
      {message && <Banner tone="danger">{message}</Banner>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={save} loading={busy}>
          {goals.length ? t("approve") : t("saveEmpty")}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          {common("cancel")}
        </Button>
      </div>
    </div>
  );
}
