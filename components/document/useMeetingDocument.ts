"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MeetingDocument } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";
import type { DocumentPerson } from "./MeetingDocument";

/** How often an open page re-reads the document (someone else's edit, a notes write). */
export const DOCUMENT_POLL_MS = 8_000;

interface DocumentView {
  doc: MeetingDocument;
  people: DocumentPerson[];
  canEdit: boolean;
  untickable?: string[];
}

/**
 * A meeting's document, kept fresh: read on mount, every DOCUMENT_POLL_MS while the tab is visible
 * (and `poll` holds), at once when `nudge` changes (a notes write landed) and right after this
 * viewer's own edit. Everyone on the page sees each other's edits within a poll (last write wins
 * per line on the server). `initial`: the server-rendered view, so the first paint needs no fetch.
 */
export function useMeetingDocument(meetingId: string | null, opts: { poll?: boolean; nudge?: unknown; initial?: DocumentView | null } = {}) {
  const [view, setView] = useState<DocumentView | null>(opts.initial ?? null);
  const inflight = useRef<AbortController | null>(null);
  const url = meetingId ? `/api/meetings/${meetingId}/document` : null;

  const refresh = useCallback(async () => {
    if (!url) return;
    inflight.current?.abort();
    const ctrl = new AbortController();
    inflight.current = ctrl;
    try {
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(10_000)]) });
      if (!res.ok) return;
      setView((await res.json()) as DocumentView);
    } catch {
      // next poll
    }
  }, [url]);

  const poll = opts.poll ?? true;
  useEffect(() => {
    if (!url) return;
    if (!opts.initial) void refresh();
    if (!poll) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, DOCUMENT_POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // `initial` only matters for the first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, poll, refresh]);

  useEffect(() => {
    if (opts.nudge != null) void refresh();
  }, [opts.nudge, refresh]);

  const onEdit = useCallback(
    async (op: LineOp): Promise<EditResult> => {
      if (!meetingId) return { ok: false, error: "failed" };
      const send = () =>
        fetch(`/api/meetings/${meetingId}/lines`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(op),
          signal: AbortSignal.timeout(30_000),
        });
      try {
        // No answer (the network): once more, the same body. Safe: an add carries its own id and
        // every other op sets a value, so a second arrival changes nothing.
        const res = await send().catch(() => send());
        const body = (await res.json().catch(() => ({}))) as { error?: string; id?: string };
        if (!res.ok) return { ok: false, error: (body.error as Exclude<EditResult, { ok: true }>["error"]) ?? "failed" };
        void refresh();
        return { ok: true, ...(body.id ? { id: body.id } : {}) };
      } catch {
        return { ok: false, error: "failed" };
      }
    },
    [meetingId, refresh],
  );

  return {
    doc: view?.doc,
    people: view?.people ?? [],
    untickable: view?.untickable ?? [],
    onEdit: view?.canEdit ? onEdit : undefined,
    refresh,
  };
}
