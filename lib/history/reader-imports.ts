import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { viewerFilter, type Reader } from "./audience";
import type { HistoryItem, HistoryKind, HistoryMeeting } from "./types";

// Imported notes (0082 "Vem ska se det här?") as one reader may read them: the reader filter here
// as well as RLS. Used by the Möten cards (lib/meetings/cards.ts).

const PAGE = 1000;

export interface ProtocolRow {
  id: string;
  meeting_date: string;
  subject?: string | null;
  audience: string | null;
}

/** The protocols `reader` reads (0082's rule, filtered here as well as by RLS), with their subject (0083) when it exists. */
async function readerProtocols(db: SupabaseClient, orgId: string, reader: Reader, tree: boolean): Promise<ProtocolRow[]> {
  for (const cols of ["id, meeting_date, subject, audience", "id, meeting_date, audience"]) {
    const { data, error } = await db.from("history_protocols").select(cols).eq("org_id", orgId).or(viewerFilter(reader, tree)).order("meeting_date");
    if (!error) return (data ?? []) as unknown as ProtocolRow[];
    if (!/subject/.test(error.message)) throw new Error(`history: protocols: ${error.message}`);
  }
  return [];
}

/** Every imported protocol `reader` reads, as history meetings with their audience. */
export async function readerImports(db: SupabaseClient, orgId: string, reader: Reader, tree: boolean): Promise<{ meetings: HistoryMeeting[]; rows: ProtocolRow[] }> {
  const protocols = await readerProtocols(db, orgId, reader, tree);
  if (!protocols.length) return { meetings: [], rows: [] };
  const visible = new Set(protocols.map((p) => p.id));
  const byProtocol = new Map<string, HistoryItem[]>();
  for (let from = 0; ; from += PAGE) {
    const res = await db
      .from("history_items")
      .select("protocol_id, position, kind, text, topic, owner, done")
      .eq("org_id", orgId)
      .order("protocol_id")
      .order("position")
      .range(from, from + PAGE - 1);
    if (res.error) throw new Error(`history: items: ${res.error.message}`);
    const page = (res.data ?? []) as { protocol_id: string; kind: HistoryKind; text: string; topic: string | null; owner: string | null; done: boolean | null }[];
    for (const r of page) {
      if (!visible.has(r.protocol_id)) continue;
      const list = byProtocol.get(r.protocol_id) ?? [];
      list.push({ kind: r.kind, text: r.text, topic: r.topic, owner: r.owner, done: r.done });
      byProtocol.set(r.protocol_id, list);
    }
    if (page.length < PAGE) break;
  }
  return {
    meetings: protocols.map((p) => ({ id: p.id, date: p.meeting_date, source: "import" as const, subject: p.subject ?? null, items: byProtocol.get(p.id) ?? [] })),
    rows: protocols,
  };
}
