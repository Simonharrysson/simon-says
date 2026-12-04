"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Presence, PresenceDiv, PresenceLi } from "@/components/motion/Presence";
import { useFlip } from "@/components/motion/useFlip";
import { Button } from "@/components/ui/button";
import { hintClass } from "@/components/ui/Field";
import { IconArrowDown, IconCheck, IconPencil, IconPlus, IconTrash } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { intlTag, type Locale } from "@/lib/i18n/config";
import { addGoal, addItem, moveItem, removeItem, renameItem, setNote, withPending, type CarriedLine, type CarryOrigin, type PrepItem } from "@/lib/prep/model";
import { cn } from "@/lib/utils";

// "Förbered möte", in the app (0096): one calm page, no steps. The agenda (add, reorder, remove,
// a note per point), "Från förra veckan" read live (text and owner only: never a status Simon Says
// can't know), and "Mål att ta upp". Every change saves by itself (PUT /api/orgs/<id>/forbered),
// one request at a time, the newest state last; a quiet "Sparat" says so. The förening's text is
// shown, never logged.

export interface PrepEditorProps {
  orgId: string;
  orgName: string;
  /** The meeting: its day (`YYYY-MM-DD`), time (`HH:MM`) and calendar event, when prepared from one. */
  date: string;
  time: string | null;
  eventId: string | null;
  eventTitle: string | null;
  items: PrepItem[];
  carried: { origin: CarryOrigin; lines: CarriedLine[] };
  /** The org has groups or customers: the preview is the whole org's rule; a group's or a customer's meeting carries its own. */
  carryScoped?: boolean;
  goals: { id: string; label: string; reason: string }[];
  /** The meeting is today: "Starta mötet" beside Klart. */
  startHref: string | null;
}

type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "retrying" } | { kind: "blocked"; reason: "forbidden" | "used"; message: string | null };

const SAVE_DELAY_MS = 600;
const RETRY_MS = 4000;

/** "tisdag 9 december 18.00" (en: "Tuesday 9 December 18:00"). */
function longWhen(date: string, time: string | null, locale: Locale): string {
  const d = new Intl.DateTimeFormat(intlTag(locale), { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Stockholm" }).format(new Date(`${date}T12:00:00Z`));
  return time ? `${d} ${locale === "en" ? time : time.replace(":", ".")}` : d;
}
/** "3 dec" (en: "3 Dec"). */
function shortDay(date: string, locale: Locale): string {
  return new Intl.DateTimeFormat(intlTag(locale), { day: "numeric", month: "short", timeZone: "Europe/Stockholm" }).format(new Date(`${date}T12:00:00Z`)).replace(".", "");
}

const newId = () => `a:${Math.random().toString(36).slice(2, 10)}`;

/** The autosave: serialized, newest state wins, retried quietly; flushed (keepalive) when the page goes. */
function useAutosave(orgId: string, base: { date: string; eventId: string | null }) {
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  const latest = useRef<{ items: PrepItem[]; time: string | null } | null>(null);
  const dirty = useRef(false);
  const running = useRef(false);
  /** The request in flight: a flush waits for it, so an older state never lands after a newer one. */
  const inflight = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopped = useRef(false);

  const body = useCallback(
    (v: { items: PrepItem[]; time: string | null }) => JSON.stringify({ date: base.date, ...(base.eventId ? { eventId: base.eventId } : { time: v.time }), items: v.items }),
    [base.date, base.eventId],
  );

  const run = useCallback(async () => {
    if (running.current || stopped.current || !dirty.current || !latest.current) return;
    running.current = true;
    dirty.current = false;
    const sent = latest.current;
    setState({ kind: "saving" });
    let next: SaveState;
    try {
      const req = fetch(`/api/orgs/${orgId}/forbered`, { method: "PUT", headers: { "content-type": "application/json" }, body: body(sent) });
      inflight.current = req.catch(() => undefined);
      const res = await req;
      if (res.ok) next = { kind: "saved" };
      else if (res.status === 403 || res.status === 409) {
        // Never retried: who may write, a used agenda, or one the caller can't see; the server's words say which.
        stopped.current = true;
        const json = (await res.json().catch(() => null)) as { message?: unknown } | null;
        next = { kind: "blocked", reason: res.status === 403 ? "forbidden" : "used", message: typeof json?.message === "string" ? json.message : null };
      } else throw new Error(String(res.status));
    } catch {
      // Not saved: try again in a while with the newest state.
      dirty.current = true;
      next = { kind: "retrying" };
      timer.current = setTimeout(() => void run(), RETRY_MS);
    }
    running.current = false;
    setState(next);
    if (dirty.current && next.kind === "saved") void run();
  }, [orgId, body]);

  const save = useCallback(
    (v: { items: PrepItem[]; time: string | null }, now = false) => {
      latest.current = v;
      dirty.current = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void run(), now ? 0 : SAVE_DELAY_MS);
    },
    [run],
  );

  /**
   * Send what is waiting right away: after the request in flight (Klart, Starta), or at once while
   * the page closes (`now`, keepalive: nothing can be awaited then).
   */
  const flush = useCallback(
    async (v?: { items: PrepItem[]; time: string | null }, opts: { now?: boolean } = {}) => {
      if (v) {
        latest.current = v;
        dirty.current = true;
      }
      if (timer.current) clearTimeout(timer.current);
      // Klart, Starta: after every save in flight (one may start another with newer state).
      if (!opts.now) while (running.current) await inflight.current;
      if (!dirty.current || !latest.current || stopped.current) return;
      dirty.current = false;
      const req = fetch(`/api/orgs/${orgId}/forbered`, { method: "PUT", headers: { "content-type": "application/json" }, body: body(latest.current), keepalive: true });
      inflight.current = req.catch(() => undefined);
      await req.then((res) => setState(res.ok ? { kind: "saved" } : { kind: "retrying" })).catch(() => undefined);
    },
    [orgId, body],
  );

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  return { state, save, flush, pending: () => dirty.current || running.current };
}

export function PrepEditor(props: PrepEditorProps) {
  const t = useTranslations("prepare");
  const ti = useTranslations("prepare.inapp");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const uid = useId();
  const [items, setItems] = useState<PrepItem[]>(props.items);
  const [time, setTime] = useState<string>(props.time ?? "");
  const [adding, setAdding] = useState("");
  const [openNotes, setOpenNotes] = useState<Set<string>>(() => new Set(props.items.filter((i) => i.note).map((i) => i.id)));
  const autosave = useAutosave(props.orgId, { date: props.date, eventId: props.eventId });
  // A meeting started from it while this page was open, or someone who may not start meetings here.
  const blocked = autosave.state.kind === "blocked" ? autosave.state : null;
  const lock = blocked !== null;
  const listRef = useRef<HTMLOListElement>(null);
  const addRef = useRef<HTMLInputElement>(null);
  useFlip(listRef, items.map((i) => i.id));

  const change = (next: PrepItem[], opts: { time?: string; now?: boolean } = {}) => {
    setItems(next);
    autosave.save({ items: next, time: (opts.time ?? time) || null }, opts.now);
  };

  // A point typed but never added still lands on the agenda when the page goes.
  const pendingRef = useRef({ items, time, adding });
  pendingRef.current = { items, time, adding };
  useEffect(() => {
    if (lock) return;
    const away = () => {
      const p = pendingRef.current;
      if (p.adding.trim()) void autosave.flush({ items: withPending(p.items, p.adding, newId()), time: p.time || null }, { now: true });
      else void autosave.flush(undefined, { now: true });
    };
    const hidden = () => document.visibilityState === "hidden" && away();
    window.addEventListener("pagehide", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", away);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [autosave, lock]);

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!adding.trim()) return;
    change(addItem(items, adding, newId()), { now: true });
    setAdding("");
    addRef.current?.focus();
  };

  const finish = async (href: string) => {
    const next = adding.trim() ? withPending(items, adding, newId()) : items;
    if (next !== items) {
      setItems(next);
      setAdding("");
    }
    await autosave.flush({ items: next, time: time || null });
    router.push(href);
  };

  const status = blocked?.message
    ? blocked.message
    : blocked?.reason === "used"
      ? ti("used")
      : blocked?.reason === "forbidden"
        ? ti("forbidden")
        : autosave.state.kind === "saving"
          ? ti("saving")
          : autosave.state.kind === "saved"
            ? ti("saved")
            : autosave.state.kind === "retrying"
              ? ti("retrying")
              : "";
  const goals = props.goals.filter((g) => !items.some((i) => i.goalId === g.id));
  const heading = props.eventTitle || ti("untitled");
  const orgHref = `/orgs/${props.orgId}`;

  return (
    <div className="mx-auto flex w-full max-w-[40rem] flex-col gap-6 px-gutter">
      <PageHeader
        back={{ href: orgHref, label: props.orgName }}
        title={t("title")}
        meta={
          <p className="text-ink-2">
            <span className="font-medium text-ink">{heading}</span> · {longWhen(props.date, props.eventId ? props.time : time || null, locale)}
          </p>
        }
      />

      <Panel
        title={t("agenda")}
        titleId={`${uid}-agenda`}
        flush
        actions={
          <p className={cn("flex min-h-6 items-center gap-1 text-sm text-ink-3 transition-opacity duration-200", !status && "opacity-0")} role="status" aria-live="polite">
            {autosave.state.kind === "saved" && !blocked && <IconCheck size={14} className="text-green" aria-hidden />}
            {status}
          </p>
        }
      >
        <p className={cn("-mt-2 px-6 pb-4", hintClass)}>{ti("agendaHint")}</p>
        <ol ref={listRef} className="flex flex-col border-t border-line" aria-labelledby={`${uid}-agenda`}>
          <Presence>
            {items.map((item, n) => (
              <PresenceLi key={item.id} data-flip={item.id}>
                <div className="flex flex-col gap-2 border-b border-line px-4 py-3 sm:px-6 [li:last-child>&]:border-b-0">
                  <div className="flex items-center gap-2">
                    <span className="w-6 flex-none text-right font-mono text-sm text-ink-3" aria-hidden>
                      {n + 1}.
                    </span>
                    {item.role === "followup" ? (
                      <span className="min-h-10 flex-1 content-center px-2 font-medium wrap-anywhere">{item.label}</span>
                    ) : (
                      <input
                        aria-label={t("itemN", { n: n + 1 })}
                        className="min-h-10 min-w-0 flex-1 rounded-md bg-transparent px-2 font-medium outline-none transition-colors duration-150 hover:bg-sunk focus-visible:bg-sunk focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-100"
                        value={item.label}
                        maxLength={200}
                        onChange={(e) => change(renameItem(items, item.id, e.target.value))}
                        disabled={lock}
                      />
                    )}
                    <div className="flex flex-none items-center">
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon={<IconPencil size={16} />}
                        aria-expanded={openNotes.has(item.id)}
                        disabled={lock && !item.note}
                        onClick={() => setOpenNotes((s) => new Set(s.has(item.id) ? [...s].filter((x) => x !== item.id) : [...s, item.id]))}
                      >
                        {ti("noteFor", { label: item.label })}
                      </Button>
                      <Button variant="ghost" size="sm" iconOnly icon={<IconArrowDown size={16} className="rotate-180" />} disabled={lock || n === 0} onClick={() => change(moveItem(items, item.id, -1))}>
                        {ti("moveUp", { label: item.label })}
                      </Button>
                      <Button variant="ghost" size="sm" iconOnly icon={<IconArrowDown size={16} />} disabled={lock || n === items.length - 1} onClick={() => change(moveItem(items, item.id, 1))}>
                        {ti("moveDown", { label: item.label })}
                      </Button>
                      {item.role !== "followup" && (
                        <Button variant="danger-ghost" size="sm" iconOnly icon={<IconTrash size={16} />} disabled={lock} onClick={() => change(removeItem(items, item.id), { now: true })}>
                          {ti("remove", { label: item.label })}
                        </Button>
                      )}
                    </div>
                  </div>
                  {item.role === "followup" && <Carried origin={props.carried.origin} lines={props.carried.lines} locale={locale} scoped={props.carryScoped === true} />}
                  <Presence>
                    {openNotes.has(item.id) && (
                      <PresenceDiv key="note" className="pl-8">
                        <textarea
                          aria-label={ti("noteFor", { label: item.label })}
                          className="block min-h-16 w-full resize-y rounded-md bg-sunk px-3 py-2 text-sm leading-normal outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-focus"
                          placeholder={ti("notePlaceholder")}
                          value={item.note ?? ""}
                          maxLength={1000}
                          rows={2}
                          onChange={(e) => change(setNote(items, item.id, e.target.value))}
                          disabled={lock}
                        />
                      </PresenceDiv>
                    )}
                  </Presence>
                </div>
              </PresenceLi>
            ))}
          </Presence>
        </ol>
        {!lock && (
          <form className="flex items-center gap-2 border-t border-line px-4 py-3 sm:px-6" onSubmit={add}>
            <span className="w-6 flex-none" aria-hidden />
            <label htmlFor={`${uid}-add`} className="sr-only">
              {t("addItem")}
            </label>
            <input
              id={`${uid}-add`}
              ref={addRef}
              value={adding}
              maxLength={200}
              placeholder={ti("addPlaceholder")}
              onChange={(e) => setAdding(e.target.value)}
              className="min-h-10 min-w-0 flex-1 rounded-md bg-sunk px-3 outline-none placeholder:text-ink-3 focus-visible:ring-2 focus-visible:ring-focus"
            />
            <Button type="submit" size="sm" icon={<IconPlus />} disabled={!adding.trim()}>
              {t("add")}
            </Button>
          </form>
        )}
      </Panel>

      {!lock && goals.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby={`${uid}-goals`}>
          <div className="flex flex-col gap-1">
            <h2 id={`${uid}-goals`} className="text-lg">
              {t("goalsTitle")}
            </h2>
            <p className={hintClass}>{t("goalsHint")}</p>
          </div>
          <ul className="flex flex-col">
            <Presence>
              {goals.map((g) => (
                <PresenceLi key={g.id}>
                  <div className="pb-2 [li:last-child>&]:pb-0">
                    <div className="flex min-h-11 flex-wrap items-center justify-between gap-3 rounded-lg bg-sunk px-4 py-2">
                      <span className="flex min-w-0 flex-col">
                        <span className="wrap-anywhere">{g.label}</span>
                        {g.reason && <span className={hintClass}>{g.reason}</span>}
                      </span>
                      <Button size="sm" variant="secondary" icon={<IconPlus />} aria-label={ti("addGoal", { label: g.label })} onClick={() => change(addGoal(items, g), { now: true })}>
                        {t("add")}
                      </Button>
                    </div>
                  </div>
                </PresenceLi>
              ))}
            </Presence>
          </ul>
        </section>
      )}

      {!props.eventId && !lock && (
        <div className="flex max-w-[12rem] flex-col gap-1">
          <label htmlFor={`${uid}-time`} className="text-sm text-ink-2">
            {ti("timeLabel")}
          </label>
          <input
            id={`${uid}-time`}
            type="time"
            value={time}
            onChange={(e) => {
              setTime(e.target.value);
              autosave.save({ items, time: e.target.value || null });
            }}
            className="min-h-10 rounded-md bg-sunk px-3 outline-none focus-visible:ring-2 focus-visible:ring-focus"
          />
        </div>
      )}

      <div className="flex flex-col gap-3 border-t border-line pt-6 sm:flex-row sm:items-center">
        {props.startHref && !lock && (
          <Button variant="primary" size="lg" onClick={() => void finish(props.startHref!)}>
            {ti("start")}
          </Button>
        )}
        <Button variant={props.startHref && !lock ? "ghost" : "primary"} size="lg" onClick={() => void finish(orgHref)}>
          {ti("done")}
        </Button>
      </div>
    </div>
  );
}

/** "Från förra veckan": the open tasks the meeting will carry, read now. Text and owner only. */
function Carried({ origin, lines, locale, scoped }: { origin: CarryOrigin; lines: CarriedLine[]; locale: Locale; scoped: boolean }) {
  const t = useTranslations("prepare");
  const ti = useTranslations("prepare.inapp");
  const scope = scoped ? <p className={hintClass}>{ti("carriedScope")}</p> : null;
  if (!lines.length) {
    const text =
      origin.kind === "none"
        ? t("noteNoMeeting")
        : origin.kind === "too_old"
          ? t("noteTooOld", { date: shortDay(origin.date, locale) })
          : origin.kind === "import"
            ? t("noteImport", { date: shortDay(origin.date, locale) })
            : t("noteMeeting", { date: shortDay(origin.date, locale) });
    return (
      <div className="flex flex-col gap-1 pl-10">
        <p className={hintClass}>{text}</p>
        {scope}
      </div>
    );
  }
  const from = origin.kind === "meeting" ? t("fromMeeting", { date: shortDay(origin.date, locale) }) : origin.kind === "import" ? t("fromImport", { date: shortDay(origin.date, locale) }) : t("fromLast");
  return (
    <div className="flex flex-col gap-1 pl-10">
      <p className={hintClass}>
        {from} {ti("carriedHint")}
      </p>
      {scope}
      <ul className="flex flex-col gap-1 text-sm" aria-label={t("fromLast")}>
        {lines.map((l) => (
          <li key={l.id} className="wrap-anywhere text-ink-2">
            {l.owner ? <span className="font-medium text-ink">{l.owner}: </span> : null}
            {l.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
