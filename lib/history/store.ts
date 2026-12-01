import type { SupabaseClient } from "@supabase/supabase-js";
import { hasTree } from "@/lib/foretag/tree";
import { defaultAudience, parseAudience, type ImportAudience } from "./audience";
import type { HistoryItem, HistoryKind, HistoryMeeting } from "./types";

// Imported protocols (0032) read with the caller's client (RLS: each batch's audience, 0082) and
// written through save_history_protocol (admins only). Items are read in pages past PostgREST's cap.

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
 * Who the history is read for:
 * - "viewer": what the caller's client may read (RLS, 0082: each batch's audience). Only with a
 *   signed-in user's client, for a screen that user alone sees (Översikt, the start screen).
 * - "everyone": only protocols EVERY member reads (audience 'org', or a row from before 0082
 *   while the tree is off), for what every member receives (the org's goals, the agenda Doc).
 *   Filtered here, so it is safe with the service-role client too.
 */
export type HistoryScope = "viewer" | "everyone";

/** Does the org use the tree (a Företag, or a förening with groups)? */
export async function orgTree(db: SupabaseClient, orgId: string): Promise<boolean> {
  const { data, error } = await db.from("orgs").select("*").eq("id", orgId).maybeSingle();
  if (error) throw new Error(`history: org: ${error.message}`);
  return hasTree(data as { kind?: string; groups_enabled?: boolean } | null);
}

/** The PostgREST filter for protocols every member reads (see everyoneReads). */
export function everyoneFilter(tree: boolean): string {
  return tree ? "audience.eq.org" : "audience.eq.org,audience.is.null";
}

/** The audience a new import is saved with: the admin's valid pick, else the default for the org. */
export async function importAudience(db: SupabaseClient, orgId: string, raw: unknown): Promise<{ ok: true; audience: ImportAudience } | { ok: false }> {
  if (raw === undefined || raw === null) return { ok: true, audience: defaultAudience(await orgTree(db, orgId)) };
  const audience = parseAudience(raw);
  return audience ? { ok: true, audience } : { ok: false };
}

/** Every imported protocol of the org the scope reads, as history meetings, oldest first. */
export async function loadImportedHistory(db: SupabaseClient, orgId: string, scope: HistoryScope): Promise<HistoryMeeting[]> {
  let query = db.from("history_protocols").select("id, meeting_date").eq("org_id", orgId);
  if (scope === "everyone") query = query.or(everyoneFilter(await orgTree(db, orgId)));
  const { data, error } = await query.order("meeting_date");
  if (error) throw new Error(`history: protocols: ${error.message}`);
  const protocols = (data ?? []) as { id: string; meeting_date: string }[];
  if (!protocols.length) return [];
  const visible = new Set(protocols.map((p) => p.id));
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
    rows.push(...page.filter((r) => visible.has(r.protocol_id)));
    if (page.length < PAGE) break;
  }
  const byProtocol = new Map<string, HistoryItem[]>();
  for (const r of rows) {
    const list = byProtocol.get(r.protocol_id) ?? [];
    list.push({ kind: r.kind, text: r.text, topic: r.topic, owner: r.owner, done: r.done });
    byProtocol.set(r.protocol_id, list);
  }
  return protocols.map((p) => ({ date: p.meeting_date, source: "import" as const, items: byProtocol.get(p.id) ?? [] }));
}

export async function saveImportedProtocol(
  db: SupabaseClient,
  input: { orgId: string; driveFileId: string; section: number; sections: number; date: string; dateFrom: "doc" | "file"; items: HistoryItem[]; audience?: ImportAudience | null },
): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }> {
  // null: a job from before 0082 (no audience on it) saves as before, under the legacy rule.
  const { data, error } = await db.rpc("save_history_protocol", {
    ...(input.audience ? { p_audience: input.audience } : {}),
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
