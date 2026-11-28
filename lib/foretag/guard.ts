import "server-only";
import { NextResponse } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { orgModules } from "@/lib/orgs/modules";
import { createSupabaseServerClient } from "@/lib/supabase/server";

// Organisationer (0072): every org has the förening's features as its base (Förbered möte, goals,
// protocol import, the meeting folder); their service-role reads follow the tree like a förening
// with groups (0054: prepare draws from whole-org meetings only). What stays kind-bound is the
// stadgar module (formats, the learned format, stadgar: a förening only, and switchable there).
// Reads are as the caller (RLS): an org they can't see is not refused here (the route's own member
// check answers). A read failure refuses (the safe side).

/** Is this org a Företag? (The Drive account, 0070, stays a förening's.) A read failure counts as yes. */
export async function isForetagOrg(orgId: string): Promise<boolean> {
  if (!isUuid(orgId)) return false;
  const db = await createSupabaseServerClient();
  const { data, error } = await db.from("orgs").select("kind").eq("id", orgId).maybeSingle();
  if (error) {
    console.error(`foretag guard: ${error.message}`);
    return true;
  }
  return (data as { kind?: string } | null)?.kind === "foretag";
}

/** Does this org use stadgar and its own notes format? A förening with the module on. A read failure: no. */
export async function hasStadgar(orgId: string): Promise<boolean> {
  if (!isUuid(orgId)) return true;
  const db = await createSupabaseServerClient();
  const { data, error } = await db.from("orgs").select("*").eq("id", orgId).maybeSingle();
  if (error) {
    console.error(`stadgar guard: ${error.message}`);
    return false;
  }
  // Not visible to the caller: the route's own member check answers.
  if (!data) return true;
  return orgModules(data as Parameters<typeof orgModules>[0]).stadgar;
}

const notFound = () => NextResponse.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });

/** A route handler's refusal for an org without stadgar (formats, the learned format), or null to go on. */
export async function refuseWithoutStadgar(orgId: string): Promise<NextResponse | null> {
  return (await hasStadgar(orgId)) ? null : notFound();
}
