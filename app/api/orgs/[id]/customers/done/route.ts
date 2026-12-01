import { NextResponse, type NextRequest } from "next/server";
import { apiT } from "@/lib/i18n/api";
import { isUuid } from "@/lib/db/ids";
import { myRole } from "@/lib/db/orgs";
import { loadBriefHistory, loadStoredBriefs } from "@/lib/history/briefs-store";
import type { BriefLine } from "@/lib/history/types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) => NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * "Gjort ✓" on a promise in the viewer's briefs (0085), and its "Ångra" (DELETE). Body
 * `{ source, item }`: the line's meeting id and item key. Only a promise line that is in the
 * briefs the viewer reads (their own tier, read with their client) can be marked; it is stored for
 * that tier with the service role, so it is hidden at once and the next build knows it is done.
 */
async function handle(request: NextRequest, id: string, undo: boolean) {
  const t = apiT(request);
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!isUuid(id)) return fail("not_found", 404, t("api.orgNotFound"));
  const role = await myRole(db, id);
  if (!role) return fail("not_found", 404, t("api.orgNotFound"));
  const body = (await request.json().catch(() => null)) as { source?: unknown; item?: unknown } | null;
  const source = typeof body?.source === "string" && isUuid(body.source) ? body.source : null;
  const item = typeof body?.item === "string" && /^[0-9a-f]{16}$/.test(body.item) ? body.item : null;
  if (!source || !item) return fail("bad_request", 400, t("api.doneNotFound"));

  const loaded = await loadBriefHistory(db, id, user.id, role === "admin").catch(() => null);
  if (!loaded) return fail("error", 500, t("api.generic"));
  const admin = supabaseAdmin();
  if (undo) {
    const { error } = await admin.from("customer_done").delete().eq("org_id", id).eq("tier", loaded.tier).eq("source_id", source).eq("item", item);
    if (error) return fail("error", 500, t("api.generic"));
    return NextResponse.json({ ok: true }, { headers: noStore });
  }
  const stored = await loadStoredBriefs(db, id, loaded.tier);
  const lines = (stored?.briefs ?? []).flatMap((b) => [b.next, ...b.watch]).filter((l): l is BriefLine => Boolean(l));
  const hit = lines.find((l) => l.kind === "promise" && l.item === item && l.source.id === source);
  // The line must be in what the viewer reads now (a source they still read).
  if (!hit || !loaded.history.some((m) => m.id === source)) return fail("not_found", 404, t("api.doneNotFound"));
  const { error } = await admin.from("customer_done").upsert({ org_id: id, tier: loaded.tier, source_id: source, item, done_by: user.id }, { onConflict: "org_id,tier,source_id,item", ignoreDuplicates: true });
  if (error) {
    console.error(`customers: done: ${error.code ?? error.message}`.slice(0, 200));
    return fail("error", 500, t("api.generic"));
  }
  return NextResponse.json({ ok: true }, { headers: noStore });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, (await params).id, false);
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, (await params).id, true);
}
