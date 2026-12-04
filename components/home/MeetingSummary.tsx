import { useTranslations } from "next-intl";
import { Panel } from "@/components/ui/Panel";
import { RememberedDisclosure } from "@/components/ui/RememberedDisclosure";
import { TALK_TIME_COOKIE } from "@/lib/ui/disclosure";
import type { StoredSummary } from "@/lib/summaries/ai";

/**
 * The meeting's structured summary (0085) at the top of its page, the same one the e-mail was made
 * from: the gist, one block per topic discussed, the open questions and the talk time. Decisions
 * and tasks stay in their own panels below (from the notes, where tasks are ticked off). Inside the
 * card only row dividers and tinted bars: no box in the box. Taltid is out of the way: a row that
 * opens it, closed by default and remembered (`talkOpen`, its cookie read on the server).
 */
export function MeetingSummary({ summary, talkOpen = false }: { summary: StoredSummary; talkOpen?: boolean }) {
  const t = useTranslations("home");
  // Without access to the transcript (forViewer) only the open questions may be left; none: no panel.
  if (!summary.gist && !summary.topics.length && !summary.openQuestions.length && !summary.talk.length) return null;
  return (
    <Panel title={t("meeting.aiTitle")} titleId="ai-summary-title">
      <div className="flex flex-col gap-5">
        {summary.gist && <p className="text-base font-semibold text-pretty wrap-anywhere">{summary.gist}</p>}

        {summary.topics.length > 0 && (
          <section aria-labelledby="ai-topics-title" className="flex flex-col gap-3">
            <h3 id="ai-topics-title" className="text-sm font-semibold text-ink-3">
              {t("meeting.aiDiscussion")}
            </h3>
            <ul className="flex flex-col divide-y divide-line">
              {summary.topics.map((topic, i) => (
                <li key={i} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
                  {/* The topic alone: no "· N min" (time figures are rarely needed; Mötestid stays in I korthet). */}
                  <p className="font-medium wrap-anywhere">{topic.name}</p>
                  {topic.bullets.length > 0 && (
                    <ul className="list-dash flex flex-col gap-1 text-sm text-ink-2">
                      {topic.bullets.map((b, j) => (
                        <li key={j} className="wrap-anywhere">
                          {b}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {summary.openQuestions.length > 0 && (
          <section aria-labelledby="ai-questions-title" className="flex flex-col gap-2 border-t border-line pt-4 first:border-t-0 first:pt-0">
            <h3 id="ai-questions-title" className="text-sm font-semibold text-ink-3">
              {t("meeting.aiQuestions")}
            </h3>
            <ul className="list-dash flex flex-col gap-1 text-sm">
              {summary.openQuestions.map((q, i) => (
                <li key={i} className="wrap-anywhere">
                  {q}
                </li>
              ))}
            </ul>
          </section>
        )}

        {summary.talk.length > 0 && (
          <RememberedDisclosure cookie={TALK_TIME_COOKIE} initialOpen={talkOpen} title={t("meeting.aiTalk")} className="border-t border-line pt-2" triggerClassName="text-ink-3">
            <ul className="flex flex-col gap-2" aria-label={t("meeting.aiTalk")}>
              {summary.talk.map((x) => (
                <li key={x.name} className="grid grid-cols-[minmax(0,8rem)_1fr_3rem] items-center gap-3 text-sm" aria-label={t("meeting.aiTalkLabel", { name: x.name, pct: x.pct })}>
                  <span className="truncate" aria-hidden="true">
                    {x.name}
                  </span>
                  <span className="h-2 overflow-hidden rounded-full bg-sunk" aria-hidden="true">
                    <span className="block h-full rounded-full bg-ink-3 motion-safe:transition-[width] motion-safe:duration-300" style={{ width: `${Math.max(1, Math.min(100, x.pct))}%` }} />
                  </span>
                  <span className="text-right tabular-nums text-ink-3" aria-hidden="true">
                    {x.pct} %
                  </span>
                </li>
              ))}
            </ul>
          </RememberedDisclosure>
        )}

        <p className="text-xs text-ink-3">{t("meeting.aiSource")}</p>
      </div>
    </Panel>
  );
}
