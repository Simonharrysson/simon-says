"use client";

import { useTranslations } from "next-intl";
import { Panel } from "@/components/ui/Panel";
import type { MeetingDocument as MeetingDocumentModel } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";
import { MeetingDocument, type DocumentPerson } from "./MeetingDocument";
import { useMeetingDocument } from "./useMeetingDocument";

/**
 * The meeting page's protocol (PR A): the document as a panel, read with the page and kept fresh
 * (someone else's edit shows within a poll), editable line by line for a member.
 */
export function DocumentPanel({
  meetingId,
  initial,
  demo,
  moments,
}: {
  meetingId: string;
  /** "Visa var det sades" after the lines the viewer may follow to the transcript (the page's MomentsProvider). */
  moments?: Record<string, number>;
  initial: { doc: MeetingDocumentModel; people: DocumentPerson[]; canEdit: boolean; untickable?: string[]; signals?: { url: string; key: string; doc: string } | null };
  /** /design: edits stay in the page (no server), and nothing is read. */
  demo?: { onEdit: (op: LineOp) => Promise<EditResult>; initialEditing?: string };
}) {
  const t = useTranslations("document");
  const served = useMeetingDocument(demo ? null : meetingId, { initial });
  const view = demo ? { ...served, onEdit: demo.onEdit } : served;
  return (
    <Panel flush title={t("title")} titleId="document-title">
      <MeetingDocument doc={view.doc} people={view.people} onEdit={view.onEdit} untickable={view.untickable} moments={moments} header={false} level={3} initialEditing={demo?.initialEditing} className="pb-2" />
    </Panel>
  );
}
