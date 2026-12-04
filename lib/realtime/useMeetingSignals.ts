"use client";

import { useEffect, useRef, useState } from "react";
import { noteChange } from "@/lib/ui/changes";
import { listen } from "./browser";
import type { SignalKind } from "./signals";

/** Where to listen: the project URL, the public anon key and the secret topics (0099_realtime.sql). */
export interface SignalConn {
  url: string;
  key: string;
}

/**
 * Live signals for one meeting. `topics`: the secret topics the app's own reads handed out (the
 * document read's, the speakers read's); none = nothing to listen to (the fallback poll covers it).
 * `onSignal(kind)` when something changed; `onRejoin()` each time a channel joins (first join and
 * after a drop: re-read, a signal may have been missed). A topic that changes (rotation) moves the
 * subscription. Returns whether every topic is joined, so the caller can slow its fallback poll.
 */
export function useMeetingSignals(
  conn: SignalConn | null | undefined,
  topics: (string | null | undefined)[],
  handlers: { onSignal: (kind: SignalKind) => void; onRejoin?: () => void },
): boolean {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });
  const [connected, setConnected] = useState(false);
  const list = topics.filter((t): t is string => Boolean(t));
  const key = list.join(" ");
  const url = conn?.url ?? "";
  const anon = conn?.key ?? "";
  const on = Boolean(url && anon && list.length);

  useEffect(() => {
    if (!on) return;
    const wanted = key.split(" ");
    const up = new Map<string, boolean>();
    const offs = wanted.map((topic) =>
      listen(
        { url, key: anon },
        topic,
        (kind) => {
          // Pages the router keeps (staleTimes) refresh when they show again (lib/ui/changes.ts).
          noteChange();
          ref.current.onSignal(kind);
        },
        (joined) => {
          up.set(topic, joined);
          setConnected(wanted.every((t) => up.get(t)));
          // Every join catches up: whatever changed before it (or while the socket was down)
          // sent its signal to nobody.
          if (joined) ref.current.onRejoin?.();
        },
      ),
    );
    return () => {
      for (const off of offs) off();
      setConnected(false);
    };
  }, [on, key, url, anon]);

  return on && connected;
}
