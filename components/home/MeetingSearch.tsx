"use client";

import { useEffect, useId, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { askMeetingsAction, searchMeetingsAction } from "@/app/(app)/hem/search-actions";
import { Presence, PresenceDiv, PresenceLi } from "@/components/motion/Presence";
import { useSlider } from "@/components/motion/Slider";
import { AppLink } from "@/components/ui/AppLink";
import { Button } from "@/components/ui/button";
import { IconSearch, IconX } from "@/components/ui/icons";
import { controlClass } from "@/components/ui/input";
import { Panel } from "@/components/ui/Panel";
import { Skeleton } from "@/components/ui/skeleton";
import type { AskOutcome } from "@/lib/search/ask";
import { hitHref, hitTime, resultHref, searchDay, searchTerms, snippetParts, type SearchHit, type SearchResult } from "@/lib/search/query";
import { cn } from "@/lib/utils";

// Sök och Fråga at the top of Hem (0101). Sök: free and instant (as you type, after a short
// pause, and on Enter): the meetings, Privat recordings and imported protocols the user may read,
// a few marked lines each, every line a link (a decision or task to its moment). Fråga: on Enter
// only (it costs a Claude call): a short answer that cites its sources, or "nothing about that".
// Arrow keys move between the input and the results; Esc clears.

type Mode = "search" | "ask";
type SearchState = { state: "idle" } | { state: "loading"; q: string } | { state: "done"; q: string; results: SearchResult[] } | { state: "error"; q: string };
type AskState = { state: "idle" } | { state: "loading" } | AskOutcome;

const DEBOUNCE_MS = 250;

export function MeetingSearch() {
  const t = useTranslations("home.search");
  const locale = useLocale() === "en" ? "en" : "sv";
  const [mode, setMode] = useState<Mode>("search");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState<SearchState>({ state: "idle" });
  const [ask, setAsk] = useState<AskState>({ state: "idle" });
  const [, startTransition] = useTransition();
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const slider = useSlider<HTMLDivElement>(mode);
  const statusId = useId();

  const runSearch = (text: string) => {
    const n = ++seq.current;
    if (!searchTerms(text).length) {
      setSearch({ state: "idle" });
      return;
    }
    setSearch((s) => (s.state === "done" ? s : { state: "loading", q: text }));
    startTransition(async () => {
      const r = await searchMeetingsAction(text).catch(() => ({ ok: false as const }));
      if (n !== seq.current) return; // a newer search is on its way
      setSearch(r.ok ? { state: "done", q: text, results: r.results } : { state: "error", q: text });
    });
  };

  const runAsk = (text: string) => {
    const n = ++seq.current;
    setAsk({ state: "loading" });
    startTransition(async () => {
      const r = await askMeetingsAction(text).catch((): AskOutcome => ({ state: "error" }));
      if (n !== seq.current) return;
      setAsk(r);
    });
  };

  // Sök as you type (free): after a short pause.
  useEffect(() => {
    if (mode !== "search") return;
    const id = window.setTimeout(() => runSearch(q), DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [q, mode]);

  const clear = () => {
    seq.current++;
    setQ("");
    setSearch({ state: "idle" });
    setAsk({ state: "idle" });
    input.current?.focus();
  };

  const links = () => [...(results.current?.querySelectorAll<HTMLElement>("[data-search-link]") ?? [])];
  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && q) {
      e.preventDefault();
      clear();
    } else if (e.key === "ArrowDown") {
      const first = links()[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const onResultsKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Escape") return;
    const all = links();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    if (e.key === "Escape") return input.current?.focus();
    const next = e.key === "ArrowDown" ? all[at + 1] : at === 0 ? input.current : all[at - 1];
    next?.focus();
  };

  const switchMode = (m: Mode) => {
    if (m === mode) return;
    seq.current++;
    setMode(m);
    setAsk({ state: "idle" });
    if (m === "ask") setSearch({ state: "idle" });
    input.current?.focus();
  };

  const status =
    mode === "search"
      ? search.state === "loading"
        ? t("searching")
        : search.state === "done"
          ? search.results.length
            ? t("count", { count: search.results.length })
            : t("none", { q: search.q })
          : search.state === "error"
            ? t("error")
            : ""
      : ask.state === "loading"
        ? t("thinking")
        : "";

  return (
    <div className="flex flex-col gap-3" data-enter-item>
      <form
        role="search"
        aria-label={t("label")}
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (mode === "search") runSearch(q);
          // One paid call at a time: Enter while it answers does nothing.
          else if (q.trim() && ask.state !== "loading") runAsk(q);
        }}
      >
        <div className="relative min-w-0 flex-1 basis-64">
          <IconSearch size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <input
            ref={input}
            type="search"
            name="q"
            value={q}
            maxLength={300}
            autoComplete="off"
            enterKeyHint={mode === "ask" ? "send" : "search"}
            aria-label={t("label")}
            aria-describedby={statusId}
            placeholder={mode === "ask" ? t("askPlaceholder") : t("placeholder")}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onInputKey}
            className={cn(controlClass, "pr-10 pl-9 [&::-webkit-search-cancel-button]:hidden")}
          />
          {q && (
            <button
              type="button"
              onClick={clear}
              aria-label={t("clear")}
              title={t("clear")}
              className="absolute top-1/2 right-1.5 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-sm text-ink-3 transition-[background-color,color,scale] duration-150 hover:bg-sunk hover:text-ink active:scale-[0.94] motion-reduce:transition-none"
            >
              <IconX size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        <div
          ref={slider.ref}
          role="group"
          aria-label={t("modeLabel")}
          data-slider={slider.ready || undefined}
          className="relative flex flex-none rounded-md bg-sunk p-1"
        >
          <span aria-hidden="true" data-slider-mark="active" className="pointer-events-none absolute top-0 left-0 rounded-[5px] bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.08)]" style={slider.activeStyle} />
          {(["search", "ask"] as const).map((m) => {
            const on = m === mode;
            return (
              <button
                key={m}
                type="button"
                aria-pressed={on}
                data-slider-key={m}
                onClick={() => switchMode(m)}
                className={cn(
                  "relative z-[1] h-8 rounded-[5px] px-3 text-sm whitespace-nowrap transition-colors duration-150 active:scale-[0.97] motion-reduce:active:scale-100",
                  on ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2",
                  on && !slider.ready && "bg-surface",
                )}
              >
                {m === "search" ? t("modeSearch") : t("modeAsk")}
              </button>
            );
          })}
        </div>
        {mode === "ask" && (
          <Button type="submit" size="md" loading={ask.state === "loading"} disabled={!q.trim()}>
            {t("submitAsk")}
          </Button>
        )}
      </form>

      {/* One line, always there in Fråga: the hint, then what is happening. Screen readers hear changes. */}
      <p id={statusId} role="status" aria-live="polite" className={cn("text-xs text-ink-3", !status && mode === "search" && "sr-only")}>
        {status || (mode === "ask" ? t("askHint") : "")}
      </p>

      <div ref={results} onKeyDown={onResultsKey}>
        <Presence>
          {mode === "search" && search.state === "done" && search.results.length > 0 && (
            <PresenceDiv key="results">
              <SearchResults results={search.results} locale={locale} />
            </PresenceDiv>
          )}
          {mode === "search" && search.state === "done" && search.results.length === 0 && (
            <PresenceDiv key="none">
              <p className="text-sm text-ink-2">{t("noneHint")}</p>
            </PresenceDiv>
          )}
          {mode === "ask" && ask.state !== "idle" && (
            <PresenceDiv key="ask">
              <AskPanel state={ask} locale={locale} />
            </PresenceDiv>
          )}
        </Presence>
      </div>
    </div>
  );
}

function SearchResults({ results, locale }: { results: SearchResult[]; locale: "sv" | "en" }) {
  const t = useTranslations("home.search");
  const title = (r: SearchResult) => r.title ?? (r.kind === "import" ? t("imported") : (r.contextName ?? t("untitled", { day: searchDay(r.startedAt, locale) })));
  // A Privat recording: "Privat · TDDE15" when its title isn't already the context's name.
  const place = (r: SearchResult) => (r.orgKind === "privat" ? (r.contextName && r.title ? `${t("privat")} · ${r.contextName}` : t("privat")) : r.orgName);
  return (
    <Panel flush>
      <ul>
        <Presence>
          {results.map((r) => (
            <PresenceLi key={`${r.kind}:${r.id}`} className="border-t border-line px-6 py-4 first:border-t-0">
              <AppLink href={resultHref(r)} data-search-link className="group/res flex flex-wrap items-baseline gap-x-2 rounded-sm text-inherit no-underline hover:no-underline">
                <span className="font-medium wrap-anywhere group-hover/res:underline">{title(r)}</span>
                <span className="text-xs text-ink-3">
                  {place(r)} · {searchDay(r.startedAt, locale)}
                </span>
              </AppLink>
              {r.hits.some((h) => h.source !== "title") && (
                <ul className="mt-2 flex flex-col gap-1">
                  {r.hits
                    .filter((h) => h.source !== "title")
                    .map((h, i) => (
                      <li key={i}>
                        <HitLine r={r} h={h} />
                      </li>
                    ))}
                </ul>
              )}
            </PresenceLi>
          ))}
        </Presence>
      </ul>
    </Panel>
  );
}

function HitLine({ r, h }: { r: SearchResult; h: SearchHit }) {
  const t = useTranslations("home.search");
  const time = hitTime(h);
  const label = h.source === "transcript" && (h.who || time) ? `${t("source.transcript")} · ${[h.who, time].filter(Boolean).join(" · ")}` : time && h.source !== "summary" ? `${t(`source.${h.source}`)} · ${time}` : t(`source.${h.source}`);
  return (
    <AppLink
      href={hitHref(r, h)}
      data-search-link
      className="press-row -mx-2 flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-inherit no-underline transition-colors duration-150 hover:bg-sunk hover:no-underline sm:flex-row sm:gap-3"
    >
      <span className="w-40 flex-none text-xs leading-5 text-ink-3 sm:truncate">{label}</span>
      <Snippet text={h.text} />
    </AppLink>
  );
}

function Snippet({ text }: { text: string }) {
  return (
    <span className="min-w-0 text-sm leading-5 text-ink-2 wrap-anywhere">
      {snippetParts(text).map((p, i) =>
        p.mark ? (
          <mark key={i} className="rounded-[3px] bg-sunk px-0.5 font-semibold text-ink">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </span>
  );
}

function AskPanel({ state, locale }: { state: Exclude<AskState, { state: "idle" }>; locale: "sv" | "en" }) {
  const t = useTranslations("home.search");
  if (state.state === "loading") {
    return (
      <Panel title={t("answerTitle")} titleId="ask-title" className="min-h-40">
        <div className="flex flex-col gap-2" aria-hidden="true">
          <Skeleton className="h-4 w-[90%]" />
          <Skeleton className="h-4 w-[75%]" />
          <Skeleton className="h-4 w-[60%]" />
        </div>
      </Panel>
    );
  }
  if (state.state !== "answer") {
    const [msg, hint] =
      state.state === "none"
        ? [t("askNone"), t("askNoneHint")]
        : state.state === "short"
          ? [t("askShort"), null]
          : state.state === "limit"
            ? [t("askLimit"), null]
            : state.state === "spend"
              ? [t("askSpend"), null]
              : [t("askError"), null];
    return (
      <Panel>
        <p className="text-sm text-ink">{msg}</p>
        {hint && <p className="mt-1 text-sm text-ink-3">{hint}</p>}
      </Panel>
    );
  }
  return (
    <Panel flush title={t("answerTitle")} titleId="ask-title">
      <p className="px-6 pb-5 text-[0.9375rem] leading-6 text-ink">
        {state.sentences.map((s, i) => (
          <span key={i}>
            {s.text}
            {s.sources.map((n) => (
              <a
                key={n}
                href={`#ask-source-${n}`}
                aria-label={t("sourceLink", { n })}
                className="ml-0.5 inline-flex h-4 min-w-4 -translate-y-1 items-center justify-center rounded-[3px] bg-sunk px-1 font-mono text-2xs text-ink-2 no-underline hover:bg-line hover:text-ink hover:no-underline"
              >
                {n}
              </a>
            ))}{" "}
          </span>
        ))}
      </p>
      <h3 className="border-t border-line px-6 pt-4 pb-1 text-xs font-medium text-ink-3">{t("sourcesTitle")}</h3>
      <ol className="pb-3">
        {state.sources.map((s) => (
          <li key={s.n} id={`ask-source-${s.n}`} className="scroll-mt-24">
            <AppLink
              href={s.href}
              data-search-link
              className="press-row flex gap-3 px-6 py-2 text-inherit no-underline transition-colors duration-150 hover:bg-sunk hover:no-underline"
            >
              <span className="w-4 flex-none pt-0.5 text-right font-mono text-xs text-ink-3">{s.n}</span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium wrap-anywhere">
                  {s.title ?? t("untitled", { day: searchDay(s.startedAt, locale) })}
                  <span className="font-normal text-ink-3">
                    {" "}
                    · {s.space} · {searchDay(s.startedAt, locale)}
                    {s.time ? ` · ${s.time}` : ""}
                  </span>
                </span>
                <span className="line-clamp-2 text-sm text-ink-2 wrap-anywhere">{s.text}</span>
              </span>
            </AppLink>
          </li>
        ))}
      </ol>
    </Panel>
  );
}
