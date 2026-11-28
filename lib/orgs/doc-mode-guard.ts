import "server-only";
import { NextResponse } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { startsDocless } from "./doc-mode";

// Doc-only features (Förbered möte's agenda Doc, the agenda Doc picker) for a förening whose
// documents live in Simon Says (0074): refused by the API too, not only hidden in the page, so a
// stale page never writes a Doc for an org that chose not to use Google Drive.

/** Does this org keep its documents in Simon Says? Read as the caller (RLS); a read failure: no. */
export async function isDoclessOrg(orgId: string): Promise<boolean> {
  if (!isUuid(orgId)) return false;
  const db = await createSupabaseServerClient();
  const { data, error } = await db.from("orgs").select("*").eq("id", orgId).maybeSingle();
  if (error) {
    console.error(`doc mode guard: ${error.message}`);
    return false;
  }
  return startsDocless(data as { doc_mode?: string | null; kind?: string | null } | null);
}

/** A route handler's refusal for such an org (409, with a message for the page), or null to go on. */
export async function refuseDocless(orgId: string, message: string): Promise<NextResponse | null> {
  return (await isDoclessOrg(orgId))
    ? NextResponse.json({ error: "needs_drive", message }, { status: 409, headers: { "cache-control": "no-store" } })
    : null;
}
