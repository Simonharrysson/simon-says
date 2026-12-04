"use client";

import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { signalKind, type SignalKind } from "./signals";

// The browser's Realtime connection (0100_realtime.sql). ANONYMOUS (the public anon key): no login
// token ever reaches JS. It listens on public Broadcast channels whose names are server-made
// secrets, handed out by the app's own authorised reads. One channel per topic, shared by every
// hook on the page; the socket closes when nothing listens any more.

let client: SupabaseClient | null = null;
let clientKey = "";

function realtimeClient(url: string, key: string): SupabaseClient {
  const id = `${url}|${key}`;
  if (client && clientKey === id) return client;
  if (client) resetRealtime();
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 5 } },
  });
  clientKey = id;
  return client;
}

type Listener = (kind: SignalKind) => void;
type StatusListener = (connected: boolean) => void;

interface Entry {
  listeners: Set<Listener>;
  status: Set<StatusListener>;
  connected: boolean;
  channel: RealtimeChannel;
}

const topics = new Map<string, Entry>();

function setConnected(e: Entry, on: boolean) {
  if (e.connected === on) return;
  e.connected = on;
  for (const s of e.status) s(on);
}

/**
 * Drop every channel and the socket. When the last listener goes, on sign-out and when the
 * signed-in account changes (AppNav), so nothing from one session keeps listening into the next.
 */
export function resetRealtime(): void {
  const c = client;
  client = null;
  clientKey = "";
  for (const e of topics.values()) {
    e.listeners.clear();
    e.status.clear();
  }
  topics.clear();
  if (c) void c.removeAllChannels().catch(() => undefined);
}

let lastAccount: string | null = null;
/** Called with the signed-in account on every app page: another account than before → reset. */
export function noteAccount(account: string): void {
  if (lastAccount !== null && lastAccount !== account) resetRealtime();
  lastAccount = account;
}

/**
 * Listen for signals on `topic` (a secret from an authorised read). `onStatus(true)` each time the
 * channel is (re)joined: the caller re-reads then, so nothing missed while away stays missing.
 * Returns the unsubscribe.
 */
export function listen(conn: { url: string; key: string }, topic: string, onSignal: Listener, onStatus: StatusListener): () => void {
  if (typeof window === "undefined" || !topic) return () => {};
  let e = topics.get(topic);
  if (!e) {
    const c = realtimeClient(conn.url, conn.key);
    const channel = c.channel(topic, { config: { private: false, broadcast: { self: false, ack: false } } });
    const entry: Entry = { listeners: new Set(), status: new Set(), connected: false, channel };
    channel
      .on("broadcast", { event: "changed" }, (msg: { payload?: unknown }) => {
        const kind = signalKind(msg?.payload);
        if (!kind) return;
        for (const l of entry.listeners) l(kind);
      })
      // realtime-js rejoins by itself after an error or a dropped socket.
      .subscribe((status) => setConnected(entry, status === "SUBSCRIBED"));
    topics.set(topic, entry);
    e = entry;
  }
  const entry = e;
  entry.listeners.add(onSignal);
  entry.status.add(onStatus);
  if (entry.connected) onStatus(true);
  return () => {
    entry.listeners.delete(onSignal);
    entry.status.delete(onStatus);
    if (entry.listeners.size || entry.status.size || topics.get(topic) !== entry) return;
    topics.delete(topic);
    const c = client;
    if (c) void c.removeChannel(entry.channel).catch(() => undefined);
    if (topics.size === 0) resetRealtime();
  };
}
