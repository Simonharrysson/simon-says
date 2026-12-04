"use client";

import { useEffect, useRef, useState } from "react";
import { listen } from "./browser";
import { liveTopic, meetingTopic, type SignalKind } from "./signals";

/**
 * Live signals for one meeting (0100_realtime.sql). `onSignal(kind)` when something changed;
 * `onRejoin()` each time a channel joins (first join and after a drop: re-read, a signal may
 * have been missed). `live`: also the members-only topic (speakers, transcript lines, corrections).
 * Returns whether the signals are flowing, so the caller can slow its fallback poll.
 */
export function useMeetingSignals(
  meetingId: string | null | undefined,
  handlers: { onSignal: (kind: SignalKind) => void; onRejoin?: () => void },
  opts: { live?: boolean; enabled?: boolean } = {},
): boolean {
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });
  const [connected, setConnected] = useState(false);
  const enabled = (opts.enabled ?? true) && Boolean(meetingId);
  const live = Boolean(opts.live);

  useEffect(() => {
    if (!enabled || !meetingId) return;
    const topics = live ? [meetingTopic(meetingId), liveTopic(meetingId)] : [meetingTopic(meetingId)];
    const up = new Map<string, boolean>();
    const offs = topics.map((topic) =>
      listen(
        topic,
        (kind) => ref.current.onSignal(kind),
        (on) => {
          up.set(topic, on);
          setConnected(topics.every((t) => up.get(t)));
          // Every join catches up: whatever changed before it (or while the socket was down)
          // sent its signal to nobody.
          if (on) ref.current.onRejoin?.();
        },
      ),
    );
    return () => {
      for (const off of offs) off();
      setConnected(false);
    };
  }, [enabled, live, meetingId]);

  return enabled && connected;
}
