"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MeetingDocument } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";
import { coalesce, fallbackMs } from "@/lib/realtime/signals";
import { useMeetingSignals, type SignalConn } from "@/lib/realtime/useMeetingSignals";
import type { DocumentPerson } from "./MeetingDocument";

/**
 * How often an open page re-reads the document when live signals are DOWN (the old pace).
 * While they flow (0100_realtime.sql) the re-read follows each change, and the poll is a calm
 * fallback (fallbackMs: a minute).
 */
export const DOCUMENT_POLL_MS = 8_000;

interface DocumentView {
  doc: MeetingDocument;
  people: DocumentPerson[];
  canEdit: boolean;
  untickable?: string[];
  /** The secret topic to listen on (0100_realtime.sql), from this viewer's own read. */
  signals?: (SignalConn & { doc: string }) | null;
}

/**
 * A meeting's document, kept fresh: read on mount, at once when the database signals a change to
 * the meeting's lines or the meeting (Realtime: an anonymous listen on the secret topic this read
 * handed out; a rotated topic arrives with the next read and moves the listen), on every (re)join of that
 * channel, when `nudge` changes (a notes write landed) and right after this viewer's own edit.
 * A fallback poll while the tab is visible (and `poll` holds): DOCUMENT_POLL_MS without signals,
 * a minute with them. An identical read changes nothing (no re-render, no flicker); a line being
 * edited keeps its draft (LineEditor holds it). `initial`: the server-rendered view.
 */
export function useMeetingDocument(meetingId: string | null, opts: { poll?: boolean; nudge?: unknown; initial?: DocumentView | null } = {}) {
  const [view, setView] = useState<DocumentView | null>(opts.initial ?? null);
  const inflight = useRef<AbortController | null>(null);
  const [lost, setLost] = useState(false);
  // The last read as text: an identical one keeps the same object (MeetingDocument's optimistic
  // overrides and every row stay as they are).
  const lastBody = useRef<string | null>(null);
  // A forced read that a newer read aborted passes its force on.
  const forceNext = useRef(false);
  const url = meetingId ? `/api/meetings/${meetingId}/document` : null;

  /** `force`: set even when unchanged (after this viewer's edit, so its optimistic state settles). */
  const refresh = useCallback(
    async (force = false) => {
      if (!url) return;
      if (force) forceNext.current = true;
      inflight.current?.abort();
      const ctrl = new AbortController();
      inflight.current = ctrl;
      try {
        const res = await fetch(url, { cache: "no-store", signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(10_000)]) });
        // Signed out, or access taken away: stop listening (the topic may have rotated anyway).
        if (res.status === 401 || res.status === 403 || res.status === 404) setLost(true);
        if (!res.ok) return;
        setLost(false);
        const text = await res.text();
        if (!forceNext.current && text === lastBody.current) return;
        forceNext.current = false;
        lastBody.current = text;
        setView(JSON.parse(text) as DocumentView);
      } catch {
        // next signal or poll
      }
    },
    [url],
  );

  const poll = opts.poll ?? true;
  // A burst of signals (a notes write: lines, then the meeting) is one read.
  const burst = useRef<ReturnType<typeof coalesce> | null>(null);
  useEffect(() => {
    const c = coalesce(() => void refresh(), { wait: 120, maxWait: 600 });
    burst.current = c;
    return () => c.cancel();
  }, [refresh]);
  const signals = poll && url && !lost ? view?.signals : null;
  const connected = useMeetingSignals(signals, [signals?.doc], {
    onSignal: (kind) => (kind === "notes" || kind === "meeting") && burst.current?.trigger(),
    onRejoin: () => burst.current?.trigger(),
  });

  const every = fallbackMs(connected, DOCUMENT_POLL_MS);
  useEffect(() => {
    if (!url) return;
    if (!opts.initial) void refresh();
    if (!poll) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, every);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // `initial` only matters for the first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, poll, refresh, every]);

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
        void refresh(true);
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
    /** Where this viewer may listen (the doc topic), for the live page's other reads; even when not polling. */
    signals: lost ? null : (view?.signals ?? null),
  };
}
