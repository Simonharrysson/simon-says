"use client";

import { Presence, PresenceLi } from "@/components/motion/Presence";
import { useTranslations } from "next-intl";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { stripPlaceholders, type TaskField, type TaskView } from "@/lib/notes/tasks";
import { cn } from "@/lib/utils";

/** The question the room is asked for what a task lacks. */
export function askKey(missing: TaskField[]): "askOwnerDue" | "askDoneWhen" {
  return missing.includes("owner") || missing.includes("due") ? "askOwnerDue" : "askDoneWhen";
}

/**
 * The task's own words, without our "☐ " marker (a locked line is the human's whole line) and
 * without the "(vem?)" placeholders older Docs had: the app never shows them.
 */
export const taskText = (t: Pick<TaskView, "text">) => stripPlaceholders(t.text.replace(/^☐\s*/, ""));

/**
 * "Uppgifter" on the live page (concrete tasks): this meeting's tasks with Vem / När / Klart när
 * as one quiet line. What a task still lacks never shouts during the meeting: a small dot, and
 * "Saknar klart när · Fråga nu" only on hover or keyboard focus (always, small, on touch screens).
 * "Fråga nu" makes the question big, for the chair to read out, until "Klar". Avsluta asks the rest.
 */
export function TasksPanel({ tasks, bare }: { tasks: TaskView[]; /** Inside the live surface: no frame of its own. */ bare?: boolean }) {
  const t = useTranslations("tasks.panel");
  const [asking, setAsking] = useState<string | null>(null);

  return (
    <section className={cn("flex flex-col", !bare && "overflow-hidden rounded-lg bg-surface shadow-panel")} aria-labelledby="tasks-title">
      <div className="flex items-center justify-between gap-3 px-6 pt-4 pb-3">
        <h2 id="tasks-title" className="text-lg tracking-[-0.02em]">
          {t("title")}
        </h2>
        {tasks.length > 0 && <span className="text-sm text-ink-3 tabular-nums">{tasks.length}</span>}
      </div>
      {tasks.length === 0 ? (
        <p className="px-6 pb-6 text-sm text-ink-3">{t("empty")}</p>
      ) : (
        <ul aria-label={t("title")}>
          {/* A task that arrives while the meeting runs opens in; nothing already there moves. */}
          <Presence>
            {tasks.map((task) => {
              const big = asking === task.id;
              const lacks = task.missing.length > 0 && !task.locked;
              const meta = [task.owner, task.due, task.doneWhen && t("doneWhenValue", { value: task.doneWhen })].filter(Boolean).join(" · ");
              const lacking = task.missing.map((f) => t(`field.${f}`)).join(", ");
              return (
                <PresenceLi key={task.id}>
                  <div className={cn("group flex flex-col gap-1 border-t border-line px-6 py-3 transition-colors duration-200", big && "bg-blue-wash")}>
                    <span className="flex items-baseline gap-2 font-semibold">
                      {lacks && (
                        // The quiet "something is missing" mark; the words are for screen readers.
                        <span className="relative top-[-0.1em] inline-block size-1.5 flex-none rounded-full bg-blue" aria-hidden="true" />
                      )}
                      <span className="min-w-0 wrap-anywhere">{taskText(task)}</span>
                    </span>
                    {task.locked ? (
                      <span className="text-sm text-ink-3">{t("editedInDoc")}</span>
                    ) : (
                      meta && <span className="text-sm text-ink-2 wrap-anywhere">{meta}</span>
                    )}
                    {lacks &&
                      (big ? (
                        <div className="flex flex-col gap-2 pt-1">
                          <p className="text-xl font-semibold text-ink">{t(askKey(task.missing))}</p>
                          <Button size="sm" variant="primary" className="self-start" onClick={() => setAsking(null)} aria-pressed>
                            {t("asked")}
                          </Button>
                        </div>
                      ) : (
                        // Closed to no height until hover or keyboard focus (open on touch screens): no gap, no noise.
                        <div className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-200 ease-out group-focus-within:grid-rows-[1fr] group-focus-within:opacity-100 group-hover:grid-rows-[1fr] group-hover:opacity-100 motion-reduce:transition-none [@media(hover:none)]:grid-rows-[1fr] [@media(hover:none)]:opacity-100">
                        <div className="-m-1 flex min-h-0 flex-wrap items-center gap-x-2 overflow-hidden p-1 text-sm text-ink-3">
                          <span>{t("lacks", { fields: lacking })}</span>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            className="-mx-1 inline-flex min-h-8 cursor-pointer items-center rounded-sm px-1 font-semibold text-blue transition-colors duration-120 hover:bg-blue-wash"
                            onClick={() => setAsking(task.id)}
                            aria-pressed={false}
                            aria-label={t("askNowFor", { task: taskText(task) })}
                          >
                            {t("askNow")}
                          </button>
                        </div>
                        </div>
                      ))}
                  </div>
                </PresenceLi>
              );
            })}
          </Presence>
        </ul>
      )}
    </section>
  );
}
