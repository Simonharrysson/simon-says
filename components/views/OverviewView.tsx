"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Banner } from "@/components/ui/Banner";
import { Button, Spinner } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconPlus, IconTrash } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Panel } from "@/components/ui/Panel";
import { basisLine } from "@/lib/dashboard/format";
import type { Overview } from "@/lib/dashboard/overview";
import type { GoalSuggestion } from "@/lib/history/digest-input";
import type { JobView } from "@/lib/history/progress";
import { HistoryImport, type ImportAccess, type ImportPhase, type ImportResult } from "./HistoryImport";
import { ProtocolUpload } from "./ProtocolUpload";
import type { GoalTier } from "@/lib/history/audience";

// The org's "Översikt" tab: first the customers (0086: a pointer to Kunder, or in an org without
// Kunder the same calm grid of subjects), then the goals (Mål) and the import of old notes. The basis line is computed on the server
// (lib/dashboard); this view runs the goals proposal.

export interface OverviewGoal {
  title: string;
  why: string | null;
  /** Whole-history proposals only: the dated lines the goal rests on (never stored). */
  evidence?: { date: string; text: string }[];
}

export type GoalsPhase =
  | { phase: "idle" }
  | { phase: "proposing" }
  /** `warning`: the daily limit (429), which resets by itself. */
  | { phase: "error"; message: string; tone?: "warning" }
  /** `tier` (0082): the audience the goals are saved for (from the proposal, or the set being edited). */
  | { phase: "editor"; goals: OverviewGoal[]; explanation?: string; suggestions?: GoalSuggestion[]; notice?: string; tier?: GoalTier }
  /** "Läs in gamla protokoll" (todo #7). `consent`: back from Google's drive.readonly consent. */
  | { phase: "import"; initial?: ImportPhase; consent?: "ok" | "nej" | "fel" | "konto"; demoNow?: number }
  /** The same from files (PDF, Word, text; 0074): no Google account needed. */
  | { phase: "upload" };

export interface OverviewViewProps {
  orgId: string;
  isAdmin: boolean;
  overview: Overview;
  goals: OverviewGoal[];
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
  /** The tier of the goal set shown (0082): "Ändra" saves it back to the same tier. */
  goalsTier?: GoalTier;
}

const MAX_GOALS = 5;

export function OverviewView({ orgId, isAdmin, overview, goals, historyCount = 0, loadError, initialGoalsPhase, importAccess, importJob, docless = false, tree = false, goalsTier = "alla", customers, now = new Date() }: OverviewViewProps) {
  const t = useTranslations("overview");
  const locale = useLocale();
  if (loadError) {
    return (
      <Banner tone="danger" title={t("loadErrorTitle")} live={false}>
        {t("loadErrorText")}
      </Banner>
    );
  }
  const o = overview;
  return (
    <div className="flex flex-col gap-6">
      {customers}
      <GoalsPanel basis={basisLine(o, now, locale)} orgId={orgId} isAdmin={isAdmin} goals={goals} canPropose={o.meetingCount >= 3 || historyCount > 0 || o.imported.count > 0} historyCount={historyCount} initial={initialGoalsPhase ?? (isAdmin && importJob ? { phase: "import", initial: { phase: "job", job: importJob } } : undefined)} importAccess={importAccess} docless={docless} tree={tree} goalsTier={goalsTier} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Goals

function GoalsPanel({
  basis,
  orgId,
  isAdmin,
  goals,
  canPropose,
  historyCount,
  initial,
  importAccess = { driveReadonly: false, email: null, meetingFolder: null },
  docless = false,
  tree = false,
  goalsTier = "alla",
}: {
  /** "Målen bygger på 11 avslutade möten …": what the goals rest on, inside the goals card. */
  basis: string;
  orgId: string;
  isAdmin: boolean;
  goals: OverviewGoal[];
  /** At least 3 own meetings, or imported protocols (the proposal reads the whole history). */
  canPropose: boolean;
  historyCount: number;
  initial?: GoalsPhase;
  importAccess?: ImportAccess;
  docless?: boolean;
  tree?: boolean;
  goalsTier?: GoalTier;
}) {
  const t = useTranslations("overview");
  const common = useTranslations("common");
  const router = useRouter();
  const [clearing, setClearing] = useState<"idle" | "confirm" | "busy">("idle");
  const [view, setView] = useState<GoalsPhase>(initial ?? { phase: "idle" });
  const proposeRef = useRef<HTMLButtonElement>(null);
  const wasEditor = useRef(false);
  // Back from the editor: focus returns to the button that opened it.
  useEffect(() => {
    if (view.phase === "editor") wasEditor.current = true;
    else if (wasEditor.current) {
      wasEditor.current = false;
      proposeRef.current?.focus();
    }
  }, [view.phase]);

  const propose = async (notice?: string) => {
    setView({ phase: "proposing" });
    try {
      const res = await fetch(`/api/orgs/${orgId}/goals/propose`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as
        | { goals?: OverviewGoal[]; explanation?: string; message?: string; others?: GoalSuggestion[]; tier?: GoalTier }
        | null;
      if (!res.ok || !json?.goals) {
        setView({
          phase: "error",
          message: `${notice ? `${notice} ` : ""}${json?.message ?? t("proposeFailed")}`,
          ...(res.status === 429 ? { tone: "warning" as const } : {}),
        });
        return;
      }
      setView({ phase: "editor", goals: json.goals, explanation: json.explanation, suggestions: json.others, notice, tier: json.tier });
    } catch {
      setView({ phase: "error", message: t("offline") });
    }
  };

  const imported = (r: ImportResult) => {
    router.refresh();
    const parts = [
      r.imported ? t("importedCount", { count: r.imported }) : "",
      r.failed ? t("failedCount", { count: r.failed }) : "",
      r.stopped ?? "",
    ].filter(Boolean);
    if (!r.imported) {
      setView({ phase: "error", message: parts.join(" ") || t("noneImported") });
      return;
    }
    void propose(parts.join(" "));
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

  const editing = view.phase === "editor" || view.phase === "import" || view.phase === "upload";
  return (
    <Panel
      title={t("goalsTitle")}
      titleId="goals-title"
      actions={
        isAdmin && !editing && view.phase !== "proposing" ? (
          <div className="flex flex-wrap gap-2">
            {goals.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setView({ phase: "editor", goals, tier: goalsTier })}>
                {t("change")}
              </Button>
            )}
            {/* Old minutes: from Drive, or as files (the only way without Drive, 0074). */}
            {isAdmin && (
              <Button variant="ghost" size="sm" onClick={() => setView({ phase: docless ? "upload" : "import" })}>
                {t("importOld")}
              </Button>
            )}
            {isAdmin && !docless && (
              <Button variant="ghost" size="sm" onClick={() => setView({ phase: "upload" })}>
                {t("uploadFiles")}
              </Button>
            )}
            <Button ref={proposeRef} variant="secondary" size="sm" onClick={() => propose()}>
              {t("propose")}
            </Button>
          </div>
        ) : undefined
      }
    >
      <p className="-mt-2 mb-4 max-w-[68ch] text-sm text-ink-3">{basis}</p>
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
          onProposal={(proposal, notice) => {
            router.refresh();
            setView({ phase: "editor", goals: proposal.goals, explanation: proposal.explanation, suggestions: proposal.others, notice, tier: proposal.tier });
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
          explanation={[view.notice, view.explanation].filter(Boolean).join(" ")}
          suggestions={view.suggestions}
          tier={view.tier ?? "alla"}
          onCancel={() => setView({ phase: "idle" })}
          onSaved={() => setView({ phase: "idle" })}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {view.phase === "proposing" && (
            <p className="text-sm text-ink-3" role="status" aria-live="polite">
              <Spinner className="align-[-0.125em]" />{" "}
              {historyCount > 0 ? t("readingHistory") : t("readingMeetings")}
            </p>
          )}
          {view.phase === "error" && <Banner tone={view.tone ?? "danger"}>{view.message}</Banner>}
          {goals.length > 0 ? (
            <ol className="flex flex-col gap-3" aria-labelledby="goals-title">
              {goals.map((g, i) => (
                <li key={`${i}-${g.title}`} className="flex gap-3">
                  <span className="w-5 flex-none text-right text-ink-3 tabular-nums">{i + 1}.</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium wrap-anywhere">{g.title}</span>
                    {g.why && <span className="text-sm text-ink-3">{g.why}</span>}
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            view.phase !== "proposing" && (
              <EmptyState title={t("noGoalsTitle")}>
                <p>
                  {isAdmin ? (canPropose ? t("noGoalsPropose") : t("noGoalsTooFew")) : t("noGoalsMember")}
                </p>
              </EmptyState>
            )
          )}
          {historyCount > 0 && view.phase !== "proposing" && (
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
          {isAdmin && goals.length === 0 && view.phase !== "proposing" && (
            <div>
              <Button variant="ghost" size="sm" icon={<IconPlus size={16} />} onClick={() => setView({ phase: "editor", goals: [{ title: "", why: null }] })}>
                {t("writeOwn")}
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function GoalsEditor({
  orgId,
  initial,
  explanation,
  suggestions = [],
  tier,
  onCancel,
  onSaved,
}: {
  orgId: string;
  initial: OverviewGoal[];
  tier: GoalTier;
  explanation?: string;
  /** From the whole-history digest: goals with their status, the admin may add them. */
  suggestions?: GoalSuggestion[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("overview");
  const common = useTranslations("common");
  const router = useRouter();
  const uid = useId();
  const [goals, setGoals] = useState(() => initial.map((g) => ({ title: g.title, why: g.why ?? "", evidence: g.evidence ?? [] })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const titleId = (i: number) => `${uid}-goal-${i}`;
  const focusSoon = (id: string) => setTimeout(() => document.getElementById(id)?.focus(), 0);
  const set = (i: number, patch: Partial<{ title: string; why: string }>) => setGoals((gs) => gs.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const remove = (i: number) => {
    setGoals((gs) => gs.filter((_, j) => j !== i));
    focusSoon(goals.length > 1 ? titleId(Math.max(0, Math.min(i, goals.length - 2))) : `${uid}-add`);
  };
  const add = () => {
    setGoals((gs) => [...gs, { title: "", why: "", evidence: [] }]);
    focusSoon(titleId(goals.length));
  };
  const empty = goals.some((g) => !g.title.trim());
  const [added, setAdded] = useState<Set<number>>(() => new Set());
  const addSuggestion = (k: number) => {
    const sg = suggestions[k];
    setGoals((gs) => [...gs, { title: sg.title, why: sg.why ?? "", evidence: sg.evidence }]);
    setAdded((a) => new Set(a).add(k));
  };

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
        body: JSON.stringify({ goals: goals.map((g) => ({ title: g.title, why: g.why || null })), tier }),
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
      {explanation && <p>{explanation}</p>}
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
              <Evidence lines={g.evidence} />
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
      {suggestions.length > 0 && <SuggestionList suggestions={suggestions} added={added} full={goals.length >= MAX_GOALS} onAdd={addSuggestion} />}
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

/** The dated protocol lines a proposed goal rests on (shown, never stored). */
function Evidence({ lines }: { lines: { date: string; text: string }[] }) {
  const t = useTranslations("overview");
  if (!lines.length) return null;
  return (
    <details className="text-sm text-ink-3">
      <summary className="cursor-pointer select-none">{t("evidence", { count: lines.length })}</summary>
      <ul className="mt-1 flex flex-col gap-1 pl-4">
        {lines.map((l, k) => (
          <li key={k}>
            <span className="tabular-nums">{l.date}</span> · {l.text}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The digest's other goals (achieved, dropped, gone quiet, current beyond 5): context, addable. */
function SuggestionList({
  suggestions,
  added,
  full,
  onAdd,
}: {
  suggestions: GoalSuggestion[];
  added: Set<number>;
  full: boolean;
  onAdd: (k: number) => void;
}) {
  const t = useTranslations("overview");
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">{t("othersTitle")}</h3>
      <p className="text-sm text-ink-3">{t("othersText")}</p>
      <ul className="flex flex-col">
        {suggestions.map((sg, k) => (
          <li key={`${k}-${sg.title}`} className="flex items-start gap-3 border-t border-line py-3 first:border-t-0">
            <Badge tone={sg.status === "achieved" ? "success" : sg.status === "current" ? "info" : "neutral"}>{t(`status.${sg.status}`)}</Badge>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium wrap-anywhere">{sg.title}</span>
              <span className="text-sm text-ink-3">
                {sg.why ? `${sg.why} ` : ""}
                {t("lastMentioned", { date: sg.lastMentioned })}
              </span>
              <Evidence lines={sg.evidence} />
            </span>
            {!added.has(k) && !full && (
              <Button variant="ghost" size="sm" icon={<IconPlus size={16} />} onClick={() => onAdd(k)}>
                {t("add")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
