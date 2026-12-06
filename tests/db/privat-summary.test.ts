import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import type { MailMessage } from "@/lib/mail";
import type { PrivatSummaryAnswer, PrivatSummaryInput, SummarizeFn } from "@/lib/privat/summary";

// 0045: the summary after a Privat recording, against the real schema with a fake Claude and a
// fake mailer (nothing leaves): stored once, tasks kept per context, "Sedan sist" from the open
// tasks, one e-mail through the gate (private_summary), never twice, and retried by the cron.

vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
const kill = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const env = mod.parseEnv({ ...testEnv, APP_URL: "https://app.test", GLOBAL_DAILY_USD: "1000000" });
  return { ...mod, getEnv: () => ({ ...env, KILL_SWITCH: kill.on }) };
});

const { ensurePrivatSpace } = await import("@/lib/privat/space");
const { sendMeetingSummaries, sendPendingSummaries } = await import("@/lib/summaries/send");
const { saveMyEmailPrefs } = await import("@/lib/email/prefs");
const { createOrg } = await import("@/lib/db/orgs");

const answer = (over: Partial<PrivatSummaryAnswer> = {}): PrivatSummaryAnswer => ({
  summary: "Vi gick igenom labb 2.",
  decisions: ["Labb 2 lämnas in på fredag"],
  facts: ["Tentan är 14 januari"],
  tasks: [
    { text: "Skriv inledningen", owner: "Kim", due: "torsdag" },
    { text: "Fixa figurerna", owner: "Anna", due: null },
  ],
  questions: ["Får man ha formelblad?"],
  people: ["Anna"],
  topics: ["labb 2"],
  previous: [],
  ...over,
});

function fakeClaude(next: (input: PrivatSummaryInput) => PrivatSummaryAnswer | "malformed") {
  const calls: PrivatSummaryInput[] = [];
  const summarize: SummarizeFn = async (input) => {
    calls.push(input);
    const a = next(input);
    if (a === "malformed") return { ok: false, reason: "malformed", detail: "x", usage: null };
    return { ok: true, value: a, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 0 } };
  };
  return { calls, summarize };
}

function fakeMailer() {
  const sent: MailMessage[] = [];
  return { sent, mailer: { send: async (m: MailMessage) => (sent.push(m), true) } };
}

describe.skipIf(!hasLocalSupabase)("Privat summary (0045)", () => {
  let user: TestUser;
  let space: string;
  let context: string;
  const db = (): SupabaseClient => adminClient();

  async function doneMeeting(minutesAgo: number, notes = true): Promise<string> {
    const started = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const { data, error } = await db()
      .from("meetings")
      .insert({ org_id: space, started_by: user.id, status: "done", context_id: context, started_at: started, ended_at: new Date().toISOString() })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    if (notes) {
      const { error: e } = await db().from("note_items").insert({ meeting_id: data.id, id: "n1", section: "decision", text: "Labb 2 på fredag" });
      if (e) throw new Error(e.message);
    }
    return data.id;
  }

  beforeAll(async () => {
    user = await createTestUser("privsum");
    // The recorder's name: a task owned by "Kim" is theirs (context_tasks.mine, 0080).
    const { error: me } = await db().auth.admin.updateUserById(user.id, { user_metadata: { full_name: "Kim Testsson" } });
    if (me) throw new Error(me.message);
    space = await ensurePrivatSpace(user.db);
    const { data } = await user.db.from("contexts").insert({ org_id: space, name: "TDDE15" }).select("id").single();
    context = data!.id;
  });

  it("first recording: summary stored, tasks in the context, one e-mail to the recorder", async () => {
    const meetingId = await doneMeeting(60);
    const claude = fakeClaude(() => answer());
    const mail = fakeMailer();
    const res = await sendMeetingSummaries(meetingId, { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize });
    expect(res?.state).toBe("sent");
    expect(claude.calls).toHaveLength(1);
    expect(claude.calls[0]).toMatchObject({ contextName: "TDDE15", locale: "sv", openTasks: [], recentDecisions: [] });
    expect(claude.calls[0].notes).toEqual(["Decision: Labb 2 på fredag"]);

    const { data: s } = await db().from("private_summaries").select("summary, decisions, context_id, mailed").eq("meeting_id", meetingId).single();
    expect(s).toMatchObject({ summary: "Vi gick igenom labb 2.", decisions: ["Labb 2 lämnas in på fredag"], context_id: context, mailed: true });
    const { data: tasks } = await user.db.from("context_tasks").select("text, owner, done, mine").eq("meeting_id", meetingId).order("position");
    expect(tasks).toEqual([
      { text: "Skriv inledningen (torsdag)", owner: null, done: false, mine: true },
      { text: "Fixa figurerna", owner: "Anna", done: false, mine: false },
    ]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe(user.email);
    expect(mail.sent[0].subject).toMatch(/^TDDE15: sammanfattning /);
    expect(mail.sent[0].text).toContain("MINA UPPGIFTER\n- Skriv inledningen (torsdag)");
    expect(mail.sent[0].text).toContain("UPPGIFTER FRÅN MÖTET\n- Anna: Fixa figurerna");
    expect(mail.sent[0].text).toContain(`https://app.test/privat/mote/${meetingId}`);
    expect(mail.sent[0].headers?.["List-Unsubscribe"]).toContain("k=private_summary");

    // Never twice: a second run neither calls Claude nor mails.
    expect(await sendMeetingSummaries(meetingId, { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize })).toBeNull();
    expect(claude.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
  });

  it("second recording: open tasks go in with ids; Sedan sist marks klart / öppen / inte nämnd and ticks the done one", async () => {
    const meetingId = await doneMeeting(10);
    const claude = fakeClaude((input) => {
      const byText = Object.fromEntries(input.openTasks.map((t) => [t.text, t.key]));
      return answer({
        decisions: [],
        tasks: [{ text: "Plugga kapitel 5", owner: null, due: null }],
        previous: [{ id: byText["Skriv inledningen (torsdag)"], status: "done" }],
      });
    });
    const mail = fakeMailer();
    expect((await sendMeetingSummaries(meetingId, { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize }))?.state).toBe("sent");
    expect(claude.calls[0].openTasks.map((t) => [t.key, t.text])).toEqual([
      ["t1", "Skriv inledningen (torsdag)"],
      ["t2", "Fixa figurerna"],
    ]);
    expect(claude.calls[0].recentDecisions).toEqual(["Labb 2 lämnas in på fredag"]);

    const { data: s } = await db().from("private_summaries").select("since_last, previous_meeting_id").eq("meeting_id", meetingId).single();
    expect((s!.since_last as { text: string; status: string }[]).map((x) => [x.text, x.status])).toEqual([
      ["Skriv inledningen (torsdag)", "done"],
      ["Fixa figurerna", "not_mentioned"],
    ]);
    expect(s!.previous_meeting_id).not.toBeNull();
    const { data: open } = await user.db.from("context_tasks").select("text").eq("context_id", context).eq("done", false).order("created_at");
    expect(open?.map((t) => t.text)).toEqual(["Fixa figurerna", "Plugga kapitel 5"]);
    // Said generally (no owner): on the recording's page, never the recorder's.
    const { data: general } = await user.db.from("context_tasks").select("mine").eq("meeting_id", meetingId).eq("text", "Plugga kapitel 5").single();
    expect(general?.mine).toBe(false);
    expect(mail.sent[0].text).not.toContain("MINA UPPGIFTER");
    expect(mail.sent[0].text).toContain("SEDAN SIST\n- Skriv inledningen (torsdag) — klart\n- Fixa figurerna (Anna) — inte nämnd");
  });

  it("two runs at once (the end hook and the cron): one Claude call, one e-mail", async () => {
    const meetingId = await doneMeeting(7);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const claude = fakeClaude(() => answer({ tasks: [] }));
    const slow: SummarizeFn = async (input, opts) => {
      await gate;
      return claude.summarize(input, opts);
    };
    const mail = fakeMailer();
    const deps = { mailer: mail.mailer, now: () => new Date(), summarize: slow };
    const first = sendMeetingSummaries(meetingId, deps);
    // Let the first run claim and count its attempt before the second one looks.
    await expect.poll(async () => (await db().from("meetings").select("summary_attempts").eq("id", meetingId).single()).data?.summary_attempts).toBe(1);
    expect(await sendMeetingSummaries(meetingId, deps)).toBeNull();
    release();
    expect((await first)?.state).toBe("sent");
    expect(claude.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
  });

  it("a malformed answer is retried by the cron, at most 3 calls, then failed (no e-mail)", async () => {
    const meetingId = await doneMeeting(5);
    const claude = fakeClaude(() => "malformed");
    const mail = fakeMailer();
    const deps = { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize };
    expect((await sendMeetingSummaries(meetingId, deps))?.state).toBe("sending");
    await sendPendingSummaries(deps, { orgId: space });
    await sendPendingSummaries(deps, { orgId: space });
    await sendPendingSummaries(deps, { orgId: space });
    expect(claude.calls).toHaveLength(3);
    const { data } = await db().from("meetings").select("summary_state, summary_attempts").eq("id", meetingId).single();
    expect(data).toEqual({ summary_state: "failed", summary_attempts: 3 });
    expect(mail.sent).toEqual([]);
  });

  it("under the kill switch nothing is called and the meeting waits for the cron", async () => {
    const meetingId = await doneMeeting(4);
    const claude = fakeClaude(() => answer());
    kill.on = true;
    try {
      expect((await sendMeetingSummaries(meetingId, { mailer: fakeMailer().mailer, now: () => new Date(), summarize: claude.summarize }))?.state).toBe("sending");
    } finally {
      kill.on = false;
    }
    expect(claude.calls).toEqual([]);
    const { data } = await db().from("meetings").select("summary_state, summary_attempts").eq("id", meetingId).single();
    expect(data).toEqual({ summary_state: "sending", summary_attempts: 0 });
    // The cron picks it up once allowed.
    const mail = fakeMailer();
    await sendPendingSummaries({ mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize }, { orgId: space });
    expect(claude.calls).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
  });

  it("nothing recorded: no call, no mail; opted out of the category: stored but not mailed", async () => {
    const empty = await doneMeeting(3, false);
    const claude = fakeClaude(() => answer());
    const mail = fakeMailer();
    expect((await sendMeetingSummaries(empty, { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize }))?.state).toBe("no_notes");
    expect(claude.calls).toEqual([]);

    expect(await saveMyEmailPrefs(user.db, { allOff: false, off: ["private_summary"] })).toBe(true);
    const meetingId = await doneMeeting(2);
    await sendMeetingSummaries(meetingId, { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize });
    expect(mail.sent).toEqual([]);
    const { data } = await db().from("private_summaries").select("mailed").eq("meeting_id", meetingId).single();
    expect(data?.mailed).toBe(false);
    await saveMyEmailPrefs(user.db, { allOff: false, off: [] });
  });

  it("a refused e-mail is retried by the cron (the claim is freed), at most 3 sends, then failed", async () => {
    const meetingId = await doneMeeting(1.5);
    const claude = fakeClaude(() => answer());
    let tries = 0;
    const refusing = { send: async () => (tries++, false) };
    const deps = { mailer: refusing, now: () => new Date(), summarize: claude.summarize };
    expect((await sendMeetingSummaries(meetingId, deps))?.state).toBe("sending");
    const row = async () => (await db().from("private_summaries").select("mail_claimed_at, mail_attempts, mailed").eq("meeting_id", meetingId).single()).data;
    expect(await row()).toEqual({ mail_claimed_at: null, mail_attempts: 1, mailed: null });
    // The cron's retry works once the provider takes it: one call to Claude in all.
    const mail = fakeMailer();
    await sendPendingSummaries({ ...deps, mailer: mail.mailer }, { orgId: space });
    expect(mail.sent).toHaveLength(1);
    expect((await row())?.mailed).toBe(true);
    expect(claude.calls).toHaveLength(1);

    // Refused every time: three sends, then failed.
    const other = await doneMeeting(1.2);
    expect((await sendMeetingSummaries(other, deps))?.state).toBe("sending");
    await sendPendingSummaries(deps, { orgId: space });
    await sendPendingSummaries(deps, { orgId: space });
    await sendPendingSummaries(deps, { orgId: space });
    const { data } = await db().from("meetings").select("summary_state").eq("id", other).single();
    expect(data?.summary_state).toBe("failed");
    expect(tries).toBe(4); // 1 for the first meeting, 3 for this one
  });

  it("a spend stop inside the call is not one of the 3 attempts", async () => {
    const meetingId = await doneMeeting(1.1);
    const spend: SummarizeFn = async () => ({ ok: false, reason: "spend", detail: "cap", usage: null });
    expect((await sendMeetingSummaries(meetingId, { mailer: fakeMailer().mailer, now: () => new Date(), summarize: spend }))?.state).toBe("sending");
    const { data } = await db().from("meetings").select("summary_state, summary_attempts, summary_lease_until").eq("id", meetingId).single();
    expect(data).toEqual({ summary_state: "sending", summary_attempts: 0, summary_lease_until: null });
    await sendPendingSummaries({ mailer: fakeMailer().mailer, now: () => new Date(), summarize: fakeClaude(() => answer()).summarize }, { orgId: space });
  });

  it("Sedan sist only looks at recordings started before this one", async () => {
    const { data: c } = await user.db.from("contexts").insert({ org_id: space, name: "Ordning" }).select("id").single();
    const insert = async (minutesAgo: number) =>
      (
        await db()
          .from("meetings")
          .insert({ org_id: space, started_by: user.id, status: "done", context_id: c!.id, started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), ended_at: new Date().toISOString() })
          .select("id")
          .single()
      ).data!.id as string;
    const earlier = await insert(30);
    const late = await insert(10);
    const later = await insert(5);
    for (const [mid, text] of [
      [earlier, "Från förr"],
      [later, "Från sen"],
    ]) {
      await db().from("note_items").insert({ meeting_id: mid, id: "n1", section: "decision", text: "x" });
      await db().from("private_summaries").insert({ meeting_id: mid, context_id: c!.id, summary: "s", decisions: [`Beslut ${text}`], mail_claimed_at: new Date().toISOString() });
      await db().from("context_tasks").insert({ context_id: c!.id, meeting_id: mid, text });
      await db().from("meetings").update({ summary_state: "sent" }).eq("id", mid);
    }
    await db().from("note_items").insert({ meeting_id: late, id: "n1", section: "decision", text: "x" });
    const claude = fakeClaude(() => answer());
    await sendMeetingSummaries(late, { mailer: fakeMailer().mailer, now: () => new Date(), summarize: claude.summarize });
    expect(claude.calls[0].openTasks.map((t) => t.text)).toEqual(["Från förr"]);
    expect(claude.calls[0].recentDecisions).toEqual(["Beslut Från förr"]);
  });

  it("2026-12-06: a task the tick gave the recorder from her own words reaches Mina uppgifter (the summary keeps the name it is given)", async () => {
    // Its own context, so no other test's open tasks join in. The tick's owner check wrote the
    // recorder's name (the voice name of a Privat space is the account's full name).
    const { data: ctx } = await user.db.from("contexts").insert({ org_id: space, name: "Läsgrupp" }).select("id").single();
    const { data: m, error } = await db()
      .from("meetings")
      .insert({ org_id: space, started_by: user.id, status: "done", context_id: ctx!.id, started_at: new Date(Date.now() - 30 * 60_000).toISOString(), ended_at: new Date().toISOString() })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    expect((await db().from("note_items").insert([
      { meeting_id: m.id, id: "n1", section: "action", kind: "task", text: "Boka grupprummet", owner: "Kim Testsson", owner_inferred: "Kim Testsson", position: 0 },
      { meeting_id: m.id, id: "n2", section: "action", kind: "task", text: "Fixa sammanfattningen", owner: null, owner_inferred: null, position: 1 },
    ])).error).toBeNull();
    // A summary that keeps each live task's owner as given (the prompt asks for the user's name exactly).
    const claude = fakeClaude((input) =>
      answer({
        decisions: [],
        tasks: input.notes.flatMap((l) => {
          const t = /^Task(?: \((.+?)\))?: (.+)$/.exec(l);
          return t ? [{ text: t[2], owner: t[1] ?? null, due: null }] : [];
        }),
      }),
    );
    const mail = fakeMailer();
    expect((await sendMeetingSummaries(m.id, { mailer: mail.mailer, now: () => new Date(), summarize: claude.summarize }))?.state).toBe("sent");
    expect(claude.calls[0].notes).toEqual(["Task (Kim Testsson): Boka grupprummet", "Task: Fixa sammanfattningen"]);
    const { data: tasks } = await user.db.from("context_tasks").select("text, owner, mine").eq("meeting_id", m.id).order("position");
    expect(tasks).toEqual([
      { text: "Boka grupprummet", owner: null, mine: true },
      { text: "Fixa sammanfattningen", owner: null, mine: false },
    ]);
    const { loadHome } = await import("@/lib/home/load");
    expect((await loadHome(user.db, user.id)).tasks.filter((t) => t.meetingId === m.id).map((t) => t.text)).toEqual(["Boka grupprummet"]);
  });

  it("contexts only exist in a Privat space", async () => {
    const r = await createOrg(user.db, "En förening");
    if (!r.ok) throw new Error("org");
    const { error } = await user.db.from("contexts").insert({ org_id: r.id, name: "Nej" });
    expect(error).not.toBeNull();
  });
});
