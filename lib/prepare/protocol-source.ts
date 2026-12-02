import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { viewerFilter } from "@/lib/history/audience";
import type { ImportedItem } from "./carry-source";

// The imported protocol (0032) "Från förra veckan" may draw from, for Förbered möte and the
// meeting start alike. Both are SHARED artefacts (the agenda Doc): only protocols every member
// reads (0082, viewerFilter(null, tree)). A failed read never fails the caller: null / [].

/** The newest imported protocol of the org on or before `date` that every member reads. */
export async function latestSharedProtocol(
  db: SupabaseClient,
  orgId: string,
  date: string,
  tree: boolean,
): Promise<{ id: string; date: string } | null> {
  let res;
  try {
    res = await db
      .from("history_protocols")
      .select("id, meeting_date")
      .eq("org_id", orgId)
      .or(viewerFilter(null, tree))
      .lte("meeting_date", date)
      .order("meeting_date", { ascending: false })
      .order("imported_at", { ascending: false })
      .limit(1);
  } catch (err) {
    res = { data: null, error: { message: (err as Error).message } };
  }
  const { data, error } = res;
  if (error) {
    console.error(`followup: protocols unavailable: ${error.message}`);
    return null;
  }
  const row = (data ?? [])[0] as { id: string; meeting_date: string } | undefined;
  return row ? { id: row.id, date: row.meeting_date } : null;
}

/** The task items of one imported protocol (open or not: the caller filters), or null when unreadable. */
export async function protocolTasks(db: SupabaseClient, orgId: string, protocolId: string): Promise<ImportedItem[] | null> {
  let res;
  try {
    res = await db
      .from("history_items")
      .select("position, kind, text, owner, done")
      .eq("org_id", orgId)
      .eq("protocol_id", protocolId)
      .eq("kind", "task")
      .order("position");
  } catch (err) {
    res = { data: null, error: { message: (err as Error).message } };
  }
  const { data, error } = res;
  if (error) {
    console.error(`followup: protocol items unavailable: ${error.message}`);
    return null;
  }
  return (data ?? []) as ImportedItem[];
}
