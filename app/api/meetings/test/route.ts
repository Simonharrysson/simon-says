import { after, NextResponse, type NextRequest } from "next/server";
import { apiT, localizeMessage, requestLocale } from "@/lib/i18n/api";
import type { Translator } from "@/lib/i18n/translator";
import { isUuid } from "@/lib/db/ids";
import { memberOrg } from "@/lib/db/orgs";
import { getEnv } from "@/lib/env";
import { endMeeting } from "@/lib/meetings/tick";
import { startMeeting, type StartResult } from "@/lib/meetings/start";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { canRunTestMeeting } from "@/lib/testmeeting/admin";
import { testRun } from "@/lib/testmeeting/agenda";
import { runFeed, seedTestSession } from "@/lib/testmeeting/feed";
import { AGENDA_FIXTURE_LINES, type FixtureLine } from "@/lib/testmeeting/fixture";

export const dynamic = "force-dynamic";
// The replay (≈ 150 s at 4×) and the final pass run after the response, in after().
export const maxDuration = 300;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number, message: string) =>
  NextResponse.json({ error, message }, { status, headers: noStore });

/**
 * Testmöte. Body: `{ "orgId": string, "mode"?: "new" | "agenda" }`. Admins only (ADMIN_EMAILS, else ALARM_EMAIL), members
 * of the org. Starts a real meeting exactly like "Starta möte" (consent given by the admin,
 * event `test_started`), seeds a test ElevenLabs session (names come from the name round), answers, and
 * then replays a fictional 10-minute meeting at 4× through the real ingest, ticks and end.
 * 409 if the org already has a live meeting; 503 under the kill switch.
 *
 * `mode: "agenda"` ("Testmöte med dagordning", A13): a Veckomöte Testmöte in the Simon Says
 * document (PR D: no Doc), replaying run A of the fictional club, or run B once the org has a
 * finished Veckomöte Testmöte (its open tasks are carried into "Från förra veckan").
 */
export async function POST(request: NextRequest) {
  const t = apiT(request);
  const startedAt = Date.now();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("unauthenticated", 401, t("api.unauthenticated"));
  if (!canRunTestMeeting(user.email)) return fail("forbidden", 403, t("api.testAdminsOnly"));

  const body = (await request.json().catch(() => null)) as { orgId?: unknown; mode?: unknown } | null;
  const orgId = typeof body?.orgId === "string" ? body.orgId : "";
  if (!isUuid(orgId)) return fail("bad_request", 400, t("api.orgMissing"));
  const mode = body?.mode ?? "new";
  if (mode !== "new" && mode !== "agenda") return fail("bad_request", 400, t("api.testUnknownMode"));
  if (getEnv().KILL_SWITCH) return fail("kill_switch", 503, t("api.killSwitch"));

  let result: StartResult;
  let lines: FixtureLine[] | undefined;
  if (mode === "agenda") {
    const started = await startAgendaTest(supabase, user, orgId, t);
    if ("response" in started) return started.response;
    ({ result, lines } = started);
  } else {
    result = await startMeeting(supabase, user, orgId, "test_started");
  }
  if (!result.ok) return fail(result.error, result.status, localizeMessage(result.message, requestLocale(request)));

  let sessionId: string;
  try {
    sessionId = await seedTestSession(result.meetingId);
  } catch (err) {
    console.error(`test meeting ${result.meetingId}: ${(err as Error).message}`);
    // Ending runs a final pass: after the response, so the 500 is immediate.
    after(() => endMeeting(result.meetingId, { abandon: true }).catch(() => undefined));
    return fail("save_failed", 500, t("api.testFailed"));
  }

  const meetingId = result.meetingId;
  after(() => (lines ? runFeed(meetingId, sessionId, startedAt, undefined, lines) : runFeed(meetingId, sessionId, startedAt)));
  return NextResponse.json({ meetingId, docUrl: result.docUrl }, { headers: noStore });
}

/**
 * Agenda mode: a Veckomöte Testmöte in the Simon Says document (PR D: no Doc, no Google call);
 * the run's lines (the second run reports the first one's tasks done).
 */
async function startAgendaTest(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  user: { id: string; email?: string | null },
  orgId: string,
  t: Translator,
): Promise<{ result: StartResult; lines: FixtureLine[] } | { response: NextResponse }> {
  // Members only, before testRun's service-role read (startMeeting checks membership again).
  if (!(await memberOrg(supabase, orgId, user.id))) return { response: fail("not_found", 404, t("api.orgNotFound")) };
  // Before the new meeting exists: only finished agenda Testmöten count.
  let run: "a" | "b";
  try {
    run = await testRun(orgId);
  } catch (err) {
    console.error(`test meeting: run: ${(err as Error).message}`);
    return { response: fail("save_failed", 500, t("api.testFailed")) };
  }
  // The standard row is ensured inside startMeeting, after its start guard.
  const result = await startMeeting(supabase, user, orgId, "test_started", { formatKind: "veckomote", isTest: true, testFixture: true });
  return { result, lines: AGENDA_FIXTURE_LINES[run] };
}
