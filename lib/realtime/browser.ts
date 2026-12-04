"use client";

import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { signalKind, type SignalKind } from "./signals";

// The browser's one Realtime connection, as the signed-in user (0100_realtime.sql). Listen-only:
// private broadcast channels whose join Realtime checks against the user's own RLS. The session
// cookie stays httpOnly; /api/realtime/token hands out the short-lived access token (never the
// refresh token, never a service key). One channel per topic, shared by every hook on the page.

interface TokenGrant {
  url: string;
  anonKey: string;
  token: string;
  expiresAt: number | null;
}

let grant: TokenGrant | null = null;
let grantAt = 0;
let pendingGrant: Promise<TokenGrant | null> | null = null;

async function fetchGrant(): Promise<TokenGrant | null> {
  try {
    const res = await fetch("/api/realtime/token", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const g = (await res.json()) as TokenGrant;
    return g?.url && g.anonKey && g.token ? g : null;
  } catch {
    return null;
  }
}

/** A token good for at least another minute (asked again before it runs out). */
async function currentGrant(): Promise<TokenGrant | null> {
  const now = Date.now();
  const expiresMs = grant?.expiresAt ? grant.expiresAt * 1000 : grantAt + 30 * 60_000;
  if (grant && expiresMs - now > 60_000) return grant;
  pendingGrant ??= fetchGrant().finally(() => (pendingGrant = null));
  const fresh = await pendingGrant;
  if (fresh) {
    grant = fresh;
    grantAt = Date.now();
  }
  return fresh;
}

let clientPromise: Promise<SupabaseClient | null> | null = null;

function realtimeClient(): Promise<SupabaseClient | null> {
  clientPromise ??= (async () => {
    const g = await currentGrant();
    if (!g) {
      // Not signed in, or the net: the pages keep their fallback poll; a later hook tries again.
      clientPromise = null;
      return null;
    }
    return createClient(g.url, g.anonKey, {
      // Third-party-token mode: no auth storage in the browser; Realtime asks this for its token
      // (at join and on its heartbeats, so a renewed token reaches the open socket).
      accessToken: async () => (await currentGrant())?.token ?? null,
      realtime: { params: { eventsPerSecond: 5 } },
    });
  })();
  return clientPromise;
}

type Listener = (kind: SignalKind) => void;
type StatusListener = (connected: boolean) => void;

interface Entry {
  listeners: Set<Listener>;
  status: Set<StatusListener>;
  connected: boolean;
  channel: RealtimeChannel | null;
  closed: boolean;
}

const topics = new Map<string, Entry>();

function setConnected(e: Entry, on: boolean) {
  if (e.connected === on) return;
  e.connected = on;
  for (const s of e.status) s(on);
}

async function open(topic: string, e: Entry) {
  const client = await realtimeClient();
  if (e.closed) return;
  if (!client) {
    // No token now (the net, a sign-in pending): try again calmly; the fallback poll covers it.
    setTimeout(() => !e.closed && void open(topic, e), 30_000);
    return;
  }
  await client.realtime.setAuth().catch(() => undefined);
  if (e.closed) return;
  const channel = client.channel(topic, { config: { private: true } });
  e.channel = channel;
  channel
    .on("broadcast", { event: "changed" }, (msg: { payload?: unknown }) => {
      const kind = signalKind(msg?.payload);
      if (!kind) return;
      for (const l of e.listeners) l(kind);
    })
    .subscribe((status) => {
      // realtime-js rejoins by itself after an error or a dropped socket.
      setConnected(e, status === "SUBSCRIBED");
    });
}

/**
 * Listen for signals on `topic`. `onStatus(true)` each time the channel is (re)joined: the caller
 * re-reads then, so nothing missed while away stays missing. Returns the unsubscribe.
 */
export function listen(topic: string, onSignal: Listener, onStatus: StatusListener): () => void {
  if (typeof window === "undefined") return () => {};
  let e = topics.get(topic);
  if (!e) {
    e = { listeners: new Set(), status: new Set(), connected: false, channel: null, closed: false };
    topics.set(topic, e);
    void open(topic, e);
  }
  const entry = e;
  entry.listeners.add(onSignal);
  entry.status.add(onStatus);
  if (entry.connected) onStatus(true);
  return () => {
    entry.listeners.delete(onSignal);
    entry.status.delete(onStatus);
    if (entry.listeners.size || entry.status.size) return;
    entry.closed = true;
    topics.delete(topic);
    const ch = entry.channel;
    if (ch) void realtimeClient().then((c) => c?.removeChannel(ch));
  };
}
