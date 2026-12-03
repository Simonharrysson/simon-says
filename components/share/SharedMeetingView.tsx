import { useLocale, useTranslations } from "next-intl";
import { MeetingDocument } from "@/components/document/MeetingDocument";
import { Panel } from "@/components/ui/Panel";
import { PublicShell } from "@/components/views/PublicShell";
import type { MeetingDocument as MeetingDocumentModel } from "@/lib/document/model";
import { formatDateTime } from "@/lib/format";

/**
 * The public page behind a share link (0092): the meeting's title, then the protocol (its date and
 * who was there on top) read-only, in one card. Nothing else of the meeting, no edit controls. The
 * link that no longer works, and too many lookups at once, get one quiet message each.
 */
export function SharedMeetingView(props: { state: "ok"; title: string; doc: MeetingDocumentModel } | { state: "gone" } | { state: "slow" }) {
  const t = useTranslations("document.share");
  const d = useTranslations("document");
  const locale = useLocale() === "en" ? "en" : "sv";
  return (
    <PublicShell signedIn={false}>
      <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-6 px-gutter">
        {props.state === "ok" ? (
          <>
            <header className="flex flex-col gap-1">
              <p className="text-sm text-ink-3">{t("publicKicker")}</p>
              <h1 className="text-2xl tracking-[-0.02em] wrap-anywhere">{props.title}</h1>
              <p className="text-ink-2">
                {formatDateTime(props.doc.startedAt, locale)}
              </p>
              {props.doc.attendees.length > 0 && <p className="text-sm text-ink-2 wrap-anywhere">{d("attendees", { names: props.doc.attendees.join(", ") })}</p>}
            </header>
            <Panel flush title={d("title")} titleId="shared-document-title">
              <MeetingDocument doc={props.doc} header={false} level={2} className="pb-2" />
            </Panel>
            <p className="text-sm text-ink-3">{t("publicFooter")}</p>
          </>
        ) : (
          <div className="flex flex-col items-start gap-3 py-[clamp(2rem,8vh,6rem)]">
            <h1 className="text-2xl">{t(props.state === "gone" ? "publicGone" : "publicSlow")}</h1>
            <p className="text-ink-2">{t(props.state === "gone" ? "publicGoneText" : "publicSlowText")}</p>
          </div>
        )}
      </div>
    </PublicShell>
  );
}
