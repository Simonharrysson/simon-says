import { NextResponse, type NextRequest } from "next/server";
import { after } from "next/server";
import { listPeople, myRole, getOrg } from "@/lib/db/orgs";
import { notifyDriveAccountReplaced } from "@/lib/google/drive-account-notify";
import { isForetagOrg } from "@/lib/foretag/guard";
import { hasTree } from "@/lib/foretag/tree";
import { storeOrgDriveAccount } from "@/lib/google/drive-account";
import {
  checkDriveAccountState,
  exchangeDriveAccountCode,
  returnPath,
  STATE_COOKIE,
  STATE_COOKIE_PATH,
} from "@/lib/google/drive-account-oauth";
import { withParam } from "@/lib/next-path";
import { appOrigin } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Google's answer to "Använd ett annat Google-konto" (lib/google/drive-account-oauth.ts). Only for
 * the user who started it (the sealed state), still an admin of the förening. Stores the förening's
 * account and returns to where it was asked: `?drivekonto=ok` (now pick the folder in that
 * account), `nej` (cancelled, or Drive unticked), `fel`. The session is never touched.
 * Logs ids and reasons only.
 *
 * Intent `export` (sealed in the state: the admin turned on "Spara i Google Docs"): only once the
 * account is stored is `orgs.google_export` set, with the admin's own client (RLS and the column
 * grant decide again). A cancel or failure leaves the setting off.
 */
export async function GET(request: NextRequest) {
  const origin = appOrigin();
  const params = request.nextUrl.searchParams;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  const check = checkDriveAccountState(request.cookies.get(STATE_COOKIE)?.value, params.get("state"), user?.id ?? null);

  const done = (path: string) => {
    const res = NextResponse.redirect(`${origin}${path}`);
    res.cookies.set(STATE_COOKIE, "", { path: STATE_COOKIE_PATH, maxAge: 0, httpOnly: true, sameSite: "lax" });
    res.headers.set("cache-control", "no-store");
    return res;
  };

  if (!check.ok) {
    console.warn(`drive account callback: refused (${check.reason})`);
    return done(user ? "/" : "/login");
  }
  const back = returnPath(check.orgId, check.from);
  const result = (r: "ok" | "nej" | "fel") => done(withParam(back, "drivekonto", r));

  // Still an admin of a förening (the role may have changed during the consent).
  const org = await getOrg(db, check.orgId);
  if (!org || org.kind === "privat" || (await isForetagOrg(check.orgId)) || (await myRole(db, check.orgId)) !== "admin") {
    console.warn(`drive account callback: ${user!.id} is no longer an admin of ${check.orgId}`);
    return done(`/orgs/${check.orgId}`);
  }

  const code = params.get("code");
  if (!code) return result(params.get("error") === "access_denied" ? "nej" : "fel");

  try {
    const exchanged = await exchangeDriveAccountCode(code, check.verifier);
    if (!exchanged.ok) {
      console.warn(`drive account callback: ${check.orgId}: ${exchanged.reason}`);
      return result(exchanged.reason === "no_drive" ? "nej" : "fel");
    }
    const a = exchanged.account;
    const { replaced } = await storeOrgDriveAccount({ orgId: check.orgId, connectedBy: user!.id, googleSub: a.sub, googleEmail: a.email, refreshToken: a.refreshToken, scope: a.scope });
    if (replaced) {
      // Another admin's account was replaced: the other admins are told (after the response).
      const by = (await listPeople(db, check.orgId).catch(() => [])).find((p) => p.member_user_id === user!.id)?.name ?? user!.email ?? "En admin";
      const notice = { orgId: check.orgId, orgName: org.name, byUserId: user!.id, byName: by, oldEmail: replaced.email, newEmail: a.email };
      const notify = () => notifyDriveAccountReplaced(notice).then(() => undefined, (e: Error) => console.error(`drive account callback: notify: ${e.message}`));
      try {
        after(notify);
      } catch {
        await notify(); // outside a request (tests)
      }
    }
    console.info(`drive account callback: ${check.orgId} connected by ${user!.id}`);
    // Never where nothing is ever exported (groups on: exportable()); the account stays connected.
    if (check.intent === "export" && !hasTree(org)) {
      const { data, error } = await db.from("orgs").update({ google_export: true }).eq("id", check.orgId).select("id");
      if (error || !(data ?? []).length) {
        console.error(`drive account callback: ${check.orgId}: turning on the export: ${error?.code ?? "no row"}`);
        return result("fel");
      }
    }
    return result("ok");
  } catch (err) {
    console.error(`drive account callback: ${check.orgId}: ${(err as Error).message}`.slice(0, 200));
    return result("fel");
  }
}
