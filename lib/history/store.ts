import type { SupabaseClient } from "@supabase/supabase-js";
import type { HistoryItem, HistoryKind, HistoryMeeting } from "./types";

// Imported protocols (0032) read with the caller's client (RLS: members of the org) and written
// through save_history_protocol (admins only). Items are read in pages past PostgREST's cap.

const PAGE = 1000;

export interface HistorySummary {
  count: number;
  first: string | null;
  last: string | null;
}

export async function historySummary(db: SupabaseClient, orgId: string): Promise<HistorySummary> {
  const { data, error } = await db.from("history_protocols").select("meeting_date").eq("org_id", orgId).order("meeting_date");
  if (error) throw new Error(`history: protocols: ${error.message}`);
  const dates = ((data ?? []) as { meeting_date: string }[]).map((r) => r.meeting_date);
  return { count: dates.length, first: dates[0] ?? null, last: dates.at(-1) ?? null };
}

interface ItemRow {
  protocol_id: string;
  position: number;
  kind: HistoryKind;
  text: string;
  topic: string | null;
  owner: string | null;
  done: boolean | null;
}

/**
 * Every imported protocol of the org as history meetings, oldest first. None while the org uses
 * the tree ("Vem ser vad"): imported notes belong to no team, so only admins may read them (0074),
 * and the callers here (goals, the digest, Översikt) feed things every member sees.
 */
export async function loadImportedHistory(db: SupabaseClient, orgId: string): Promise<HistoryMeeting[]> {
  const { data: org, error: orgError } = await db.from("orgs").select("groups_enabled").eq("id", orgId).maybeSingle();
  if (orgError) throw new Error(`history: org: ${orgError.message}`);
  if ((org as { groups_enabled?: boolean } | null)?.groups_enabled) return [];
  const protocols = await listProtocols(db, orgId);
  if (!protocols.length) return [];
  const rows: ItemRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const res = await db
      .from("history_items")
      .select("protocol_id, position, kind, text, topic, owner, done")
      .eq("org_id", orgId)
      .order("protocol_id")
      .order("position")
      .range(from, from + PAGE - 1);
    if (res.error) throw new Error(`history: items: ${res.error.message}`);
    const page = (res.data ?? []) as ItemRow[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  const byProtocol = new Map<string, HistoryItem[]>();
  for (const r of rows) {
    const list = byProtocol.get(r.protocol_id) ?? [];
    list.push({ kind: r.kind, text: r.text, topic: r.topic, owner: r.owner, done: r.done });
    byProtocol.set(r.protocol_id, list);
  }
  return protocols.map((p) => ({ id: p.id, date: p.meeting_date, source: "import" as const, subject: p.subject ?? null, items: byProtocol.get(p.id) ?? [] }));
}

/** The org's protocols, oldest first, with their subject (0082; before it is applied, without). */
async function listProtocols(db: SupabaseClient, orgId: string): Promise<{ id: string; meeting_date: string; subject?: string | null }[]> {
  const read = (cols: string) => db.from("history_protocols").select(cols).eq("org_id", orgId).order("meeting_date");
  let { data, error } = await read("id, meeting_date, subject");
  if (error && /subject/.test(error.message)) ({ data, error } = await read("id, meeting_date"));
  if (error) throw new Error(`history: protocols: ${error.message}`);
  return (data ?? []) as unknown as { id: string; meeting_date: string; subject?: string | null }[];
}

/** The subject the extraction read (0082). Best effort: a failure leaves the protocol without one. */
export async function setProtocolSubject(db: SupabaseClient, orgId: string, protocolId: string, subject: string | null): Promise<void> {
  if (!subject) return;
  const { error } = await db.rpc("set_history_protocol_subject", { p_org_id: orgId, p_protocol_id: protocolId, p_subject: subject });
  if (error) console.error(`history: subject: ${error.code ?? error.message}`.slice(0, 200));
}

export async function saveImportedProtocol(
  db: SupabaseClient,
  input: { orgId: string; driveFileId: string; section: number; sections: number; date: string; dateFrom: "doc" | "file"; items: HistoryItem[] },
): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }> {
  const { data, error } = await db.rpc("save_history_protocol", {
    p_org_id: input.orgId,
    p_drive_file_id: input.driveFileId,
    p_section: input.section,
    p_sections: input.sections,
    p_meeting_date: input.date,
    p_date_from: input.dateFrom,
    p_items: input.items,
  });
  return error ? { ok: false, code: error.code ?? null, message: error.message } : { ok: true, id: data as string };
}

/** An admin's correction of a protocol's date (one that came from the file's creation date). */
export async function setProtocolDate(db: SupabaseClient, orgId: string, protocolId: string, date: string): Promise<{ ok: boolean; code: string | null }> {
  const { data, error } = await db.rpc("set_history_protocol_date", { p_org_id: orgId, p_protocol_id: protocolId, p_date: date });
  if (error) return { ok: false, code: error.code ?? null };
  return { ok: data === true, code: null };
}

/** Tab ids of the transcript tabs Simon Says wrote for the org's meetings: never read by an import. */
export async function transcriptTabIds(db: SupabaseClient, orgId: string): Promise<Set<string>> {
  const { data, error } = await db.from("meetings").select("transcript_tab_id").eq("org_id", orgId).not("transcript_tab_id", "is", null);
  if (error) throw new Error(`history: transcript tabs: ${error.message}`);
  return new Set(((data ?? []) as { transcript_tab_id: string }[]).map((r) => r.transcript_tab_id));
}

/** Drive ids of the org's own Simon Says Docs (their meetings are already in the history). */
export async function ownDocIds(db: SupabaseClient, orgId: string, docIds: string[]): Promise<Set<string>> {
  if (!docIds.length) return new Set();
  const { data, error } = await db.from("meetings").select("doc_id").eq("org_id", orgId).in("doc_id", docIds);
  if (error) throw new Error(`history: own docs: ${error.message}`);
  return new Set(((data ?? []) as { doc_id: string }[]).map((r) => r.doc_id));
}
