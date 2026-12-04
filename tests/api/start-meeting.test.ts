import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Filter = [op: string, col: string, val: unknown];
interface Query {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  payload?: unknown;
  filters: Filter[];
}

const m = vi.hoisted(() => ({
  user: { id: "u1", email: "Starter@x.se" } as { id: string; email: string } | null,
  active: [] as { id: string }[],
  getOrg: vi.fn(),
  myRole: vi.fn(),
  memberEmails: vi.fn(),
  recordDocShares: vi.fn(),
  trashDoc: vi.fn(),
  getGoogleAuth: vi.fn(),
  /** org_drive_accounts (0070): the förening's own Drive account, or none. */
  driveAccount: null as null | Record<string, unknown>,
  createMeetingDoc: vi.fn(),
  createFormatDoc: vi.fn(),
  addTranscriptTab: vi.fn(),
  checkAgendaDoc: vi.fn(),
  anchorAgenda: vi.fn(),
  cleanupLosingAnchor: vi.fn(async (..._a: unknown[]) => 3),
  readNotesTab: vi.fn(),
  renderItems: vi.fn(),
  insert: vi.fn(),
  logEvent: vi.fn(),
  del: vi.fn(),
  killSwitch: false,
  /** The user's live meetings (any org) and meetings started in the last hour, as the admin client sees them. */
  liveRows: (): { id: string; started_at: string }[] => [],
  recentRows: (): { id: string; started_at: string }[] => [],
  guard: vi.fn(async (_fn: string, _args: unknown) => ({ data: "ok" as string, error: null })),
  /** foretag_can_see (the meetings rule): may the starter see that earlier meeting? Default yes. */
  canSee: vi.fn(async (_args: { p_user: string; p_meeting_id: string }) => ({ data: true as boolean, error: null })),
  /** Imported protocols the starter's own client reads (RLS, their audience). Default: every one. */
  userReads: (_protocolId: string): boolean => true,
  /** Rows of other tables, as the admin client sees them. */
  docMeetings: [] as { id: string; doc_id: string; status: string }[],
  prevMeetings: [] as { id: string; org_id: string; is_test: boolean; status: string; started_at: string; agenda_doc?: boolean; test_fixture?: boolean }[],
  profiles: [] as { id: string; org_id: string; kind: string; profile: unknown; is_default: boolean; created_at?: string }[],
  people: [] as { id: string; name: string; role: string | null; org_id: string }[],
  /** format_templates rows (0093): a deleted one's format is never started with. */
  templates: [] as { format_profile_id: string; deleted_at: string | null }[],
  noteRows: [] as Record<string, unknown>[],
  noteInsert: vi.fn(),
  meetingUpdate: vi.fn(),
  noteUpdate: vi.fn(),
  profileInsert: vi.fn(),
  queries: [] as Query[],
  /** prepared_agendas rows (0033), as the admin client sees them. */
  prepared: [] as Record<string, unknown>[],
  /** Imported old protocols (0032) and their items, as the admin client sees them. */
  protocols: [] as { id: string; org_id: string; meeting_date: string; audience: string | null }[],
  historyItems: [] as { protocol_id: string; org_id: string; position: number; kind: string; text: string; owner: string | null; done: boolean | null }[],
  /** Företag (0050): the start plan (lib/foretag/start.ts). */
  planForetag: vi.fn(),
  saveAttendees: vi.fn(),
  /** Kunder without the tree (0072). */
  customerForEvent: vi.fn(),
  /** Privat contexts (0045). */
  contexts: [] as { id: string; org_id: string; name: string }[],
}));

const has = (q: Query, op: string, col: string) => q.filters.some((f) => f[0] === op && f[1] === col);
const val = (q: Query, col: string) => q.filters.find((f) => f[1] === col)?.[2];

/** The admin client's answer to one query: `{ data, error }` with `data` an array (or null for writes). */
async function adminAnswer(q: Query): Promise<{ data: unknown; error: null }> {
  m.queries.push(q);
  const ok = (data: unknown) => ({ data, error: null });
  if (q.table === "meetings") {
    if (q.op === "insert") return m.insert(q.payload);
    if (q.op === "update") return (m.meetingUpdate(q.payload, val(q, "id")), ok(null));
    if (q.op === "delete") return (m.del(val(q, "id")), ok(null));
    if (has(q, "eq", "doc_id")) {
      const statuses = val(q, "status") as string[];
      return ok(m.docMeetings.filter((r) => r.doc_id === val(q, "doc_id") && statuses.includes(r.status)));
    }
    if (has(q, "eq", "started_by") && has(q, "gte", "started_at")) return ok(m.recentRows());
    if (has(q, "eq", "started_by")) return ok(m.liveRows());
    if (has(q, "eq", "is_test")) {
      return ok(
        m.prevMeetings
          .filter((r) => r.org_id === val(q, "org_id") && r.is_test === val(q, "is_test") && r.status === "done")
          .filter((r) => !has(q, "eq", "agenda_doc") || (r.agenda_doc ?? false) === val(q, "agenda_doc"))
          .filter((r) => !has(q, "eq", "test_fixture") || (r.test_fixture ?? false) === val(q, "test_fixture"))
          .sort((a, b) => b.started_at.localeCompare(a.started_at)),
      );
    }
  }
  if (q.table === "format_profiles") {
    if (q.op === "insert") return ok([{ id: m.profileInsert(q.payload) }]);
    return ok(
      m.profiles.filter((p) =>
        q.filters.every(([op, col, v]) => op !== "eq" || (p as Record<string, unknown>)[col] === v),
      ),
    );
  }
  if (q.table === "format_templates") return ok(m.templates.filter((t) => t.format_profile_id === val(q, "format_profile_id")));
  if (q.table === "people") return ok(m.people.filter((p) => p.org_id === val(q, "org_id")));
  if (q.table === "org_drive_accounts") return ok(m.driveAccount ? [m.driveAccount] : []);
  if (q.table === "history_protocols") {
    // The shared-reader filter (viewerFilter(null, tree)): "audience.eq.org[,audience.is.null]".
    const or = String(q.filters.find(([op]) => op === "or")?.[2] ?? "");
    const readable = (a: string | null) => (a === null ? or.split(",").includes("audience.is.null") : or.split(",").includes(`audience.eq.${a}`));
    const lte = q.filters.find(([op, col]) => op === "lte" && col === "meeting_date")?.[2] as string;
    return ok(
      m.protocols
        .filter((r) => r.org_id === val(q, "org_id") && readable(r.audience) && r.meeting_date <= lte)
        .sort((a, b) => b.meeting_date.localeCompare(a.meeting_date))
        .map(({ id, meeting_date }) => ({ id, meeting_date })),
    );
  }
  if (q.table === "history_items") {
    return ok(m.historyItems.filter((r) => r.org_id === val(q, "org_id") && r.protocol_id === val(q, "protocol_id") && r.kind === val(q, "kind")));
  }
  if (q.table === "prepared_agendas") return ok(m.prepared.filter((p) => p.org_id === val(q, "org_id") && p.doc_id === val(q, "doc_id")));
  if (q.table === "note_items") {
    if (q.op === "insert") return (m.noteInsert(q.payload), ok(null));
    if (q.op === "update") return (m.noteUpdate(q.payload, val(q, "id")), ok(null));
    return ok(m.noteRows.filter((r) => r.meeting_id === val(q, "meeting_id")));
  }
  if (q.table === "org_goals") {
    // The goal set the starter reads (0082): every row here is the whole org's ('alla').
    const ids = q.filters.find(([op, col]) => op === "in" && col === "id")?.[2] as string[] | undefined;
    return ok(GOAL_ROWS.filter((g) => g.org_id === val(q, "org_id") && (!ids || ids.includes(g.id))).map((g) => ({ ...g, tier: "alla" })));
  }
  // Privat (0045): the space's contexts.
  if (q.table === "contexts") {
    if (q.op === "update") return ok(null);
    return ok(m.contexts.filter((c) => c.id === val(q, "id") && c.org_id === val(q, "org_id")));
  }
  // The starter's role, for the goal tier they read (0082).
  if (q.table === "org_members") return ok(val(q, "user_id") === m.user?.id ? [{ role: "admin" }] : []);
  throw new Error(`unexpected admin query ${q.op} ${q.table}`);
}

/** "Mål att ta upp" (todo #12): the förening's goals as org_goals holds them. */
const GOAL_ROWS = [{ id: "00000000-0000-4000-8000-0000000000a1", org_id: "", title: "Ny lokal för styrelsen" }];

/** A chainable, awaitable PostgREST stand-in recording the filters. */
function builder(table: string) {
  const q: Query = { table, op: "select", filters: [] };
  let one = false;
  const b: Record<string, unknown> = {
    select: () => b,
    insert: (p: unknown) => ((q.op = "insert"), (q.payload = p), b),
    update: (p: unknown) => ((q.op = "update"), (q.payload = p), b),
    delete: () => ((q.op = "delete"), b),
    order: () => b,
    limit: () => b,
    maybeSingle: () => ((one = true), b),
    single: () => ((one = true), b),
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      adminAnswer(q)
        .then((r) => (one && Array.isArray(r.data) ? { ...r, data: r.data[0] ?? null } : r))
        .then(resolve, reject),
  };
  b.or = (v: string) => (q.filters.push(["or", "", v]), b);
  for (const op of ["eq", "in", "lt", "gte", "lte", "is"]) b[op] = (col: string, v: unknown) => (q.filters.push([op, col, v]), b);
  return b;
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: m.user } }) },
    from: (table: string) =>
      table === "history_protocols"
        ? // The starter's own read of an imported protocol (RLS): its audience decides.
          { select: () => ({ eq: (_col: string, id: string) => ({ limit: async () => ({ data: m.protocols.some((p) => p.id === id) && m.userReads(id) ? [{ id }] : [], error: null }) }) }) }
        : { select: () => ({ eq: () => ({ in: () => ({ limit: async () => ({ data: m.active, error: null }) }) }) }) },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: () => ({
    rpc: (fn: string, args: unknown) => (fn === "foretag_can_see" ? m.canSee(args as { p_user: string; p_meeting_id: string }) : m.guard(fn, args)),
    from: (table: string) => builder(table),
  }),
}));
vi.mock("@/lib/db/orgs", () => ({ getOrg: m.getOrg, myRole: m.myRole }));
vi.mock("@/lib/db/members", () => ({ orgMemberList: m.memberEmails }));
vi.mock("@/lib/docs/access", () => ({ recordDocShares: m.recordDocShares }));
vi.mock("@/lib/db/events", () => ({ logEvent: m.logEvent }));
vi.mock("@/lib/docs/create", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/docs/create")>()),
  createMeetingDoc: m.createMeetingDoc,
  createFormatDoc: m.createFormatDoc,
  addTranscriptTab: m.addTranscriptTab,
  trashDoc: m.trashDoc,
}));
vi.mock("@/lib/agenda/access", () => ({ checkAgendaDoc: m.checkAgendaDoc }));
vi.mock("@/lib/agenda/anchor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agenda/anchor")>()),
  anchorAgenda: m.anchorAgenda,
  cleanupLosingAnchor: m.cleanupLosingAnchor,
}));
vi.mock("@/lib/docs/notes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/docs/notes")>()),
  readNotesTab: m.readNotesTab,
  renderItems: m.renderItems,
}));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ KILL_SWITCH: m.killSwitch }) }));
vi.mock("@/lib/google/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/client")>()),
  getGoogleAuth: m.getGoogleAuth,
  // The förening's account (0070): a client named after its label, never a real refresh.
  clientForRefreshToken: async (label: string) => ({ who: label }),
}));
vi.mock("@/lib/crypto", () => ({ decrypt: (b: string) => b, encrypt: (b: string) => b }));

vi.mock("@/lib/foretag/start", () => ({ planForetagStart: m.planForetag, saveAttendees: m.saveAttendees, customerForEvent: m.customerForEvent }));

const { POST } = await import("@/app/api/meetings/route");
const { startMeeting } = await import("@/lib/meetings/start");
const { createSupabaseServerClient } = await import("@/lib/supabase/server");
const { VECKOMOTE, STYRELSEPROTOKOLL } = await import("@/lib/formats/standard");
const { skeletonOutline } = await import("@/lib/formats/skeleton");
const { withGoalItems } = await import("@/lib/prepare/goals");

const ORG = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const call = (body: unknown) =>
  POST(
    new NextRequest("https://x.test/api/meetings", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );

beforeEach(() => {
  Object.assign(m, { user: { id: "u1", email: "Starter@x.se" }, active: [], killSwitch: false, templates: [] });
  m.getOrg.mockReset().mockResolvedValue({ id: ORG, name: "Styrelsen", share_transcript: true, kind: "forening", doc_mode: "drive", meeting_folder_id: "folder1" });
  m.myRole.mockReset().mockResolvedValue("member");
  m.memberEmails.mockReset().mockResolvedValue([
    { userId: "u1", email: "starter@x.se", role: "admin" },
    { userId: "u2", email: "b@x.se", role: "member" },
  ]);
  for (const g of [m.recordDocShares, m.trashDoc, m.getGoogleAuth, m.createMeetingDoc, m.createFormatDoc, m.addTranscriptTab, m.checkAgendaDoc, m.anchorAgenda, m.cleanupLosingAnchor, m.readNotesTab, m.renderItems]) {
    g.mockReset();
  }
  m.driveAccount = null;
  m.insert.mockReset().mockResolvedValue({ error: null });
  m.logEvent.mockReset().mockResolvedValue(undefined);
  m.del.mockReset();
  m.liveRows = () => [];
  m.recentRows = () => [];
  m.guard.mockReset().mockResolvedValue({ data: "ok", error: null });
  m.canSee.mockReset().mockResolvedValue({ data: true, error: null });
  m.userReads = () => true;
  m.noteInsert.mockReset();
  m.meetingUpdate.mockReset();
  m.noteUpdate.mockReset();
  m.profileInsert.mockReset().mockReturnValue("std1");
  Object.assign(m, { docMeetings: [], prevMeetings: [], profiles: [], people: [], noteRows: [], queries: [], prepared: [], protocols: [], historyItems: [], contexts: [] });
});

const AGENDA_DOC = "1AbCdEfGhIjKlMnOpQrStUvWxYz";
const PROFILE_ID = "11111111-2222-3333-4444-555555555555";
const insertedRow = () => m.insert.mock.calls.at(-1)![0];
const eventsOf = (kind: string) => m.logEvent.mock.calls.filter((c) => c[1] === kind);
/** No Google call of any kind (PR D: a start never makes, reads or writes a Doc). */
function expectNoGoogle() {
  for (const g of [m.getGoogleAuth, m.createMeetingDoc, m.createFormatDoc, m.checkAgendaDoc, m.anchorAgenda, m.cleanupLosingAnchor, m.addTranscriptTab, m.readNotesTab, m.renderItems, m.trashDoc, m.recordDocShares]) {
    expect(g).not.toHaveBeenCalled();
  }
  expect(m.queries.some((q) => q.table === "org_drive_accounts" || q.table === "prepared_agendas")).toBe(false);
}
/** Nothing was written anywhere: no meeting row, no note rows, no format row, no events. */
function expectNoWrites() {
  expect(m.insert).not.toHaveBeenCalled();
  expect(m.noteInsert).not.toHaveBeenCalled();
  expect(m.profileInsert).not.toHaveBeenCalled();
  expect(m.logEvent).not.toHaveBeenCalled();
  expectNoGoogle();
}
/** The outline and roles a format meeting is inserted with. */
const outlineOf = (profile: Parameters<typeof skeletonOutline>[0]) => {
  const items = skeletonOutline(profile);
  return { agenda_outline: items, agenda_roles: Object.fromEntries(items.map((i) => [i.key, i.role])) };
};
/** Veckomöte's followup item ("Från förra veckan"). */
const followupKey = () => skeletonOutline(VECKOMOTE).find((i) => i.role === "followup")!.key;

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

describe("POST /api/meetings (PR D: the protocol is the Simon Says document)", () => {
  it("Standard: no Google call, no Doc; a topic-led meeting row; returns meetingId and an empty docUrl", async () => {
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.docUrl).toBe("");
    expect(json.title).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}\.\d{2} Mötesprotokoll – Styrelsen$/);
    expect(json).toMatchObject({ shareFailed: 0, missedMeetingFolder: false, agenda: false, appended: [], carried: 0, warnings: [] });
    expectNoGoogle();
    const row = insertedRow();
    expect(row).toMatchObject({
      id: json.meetingId,
      org_id: ORG,
      started_by: "u1",
      doc_id: null,
      notes_tab_id: null,
      transcript_tab_id: null,
      header_range: null,
      header_rendered: null,
      section_ranges: { app_topics: true },
      status: "live",
      agenda_doc: false,
      layout: "v1",
      format_profile_id: null,
      agenda_roles: {},
    });
    expect(row).not.toHaveProperty("agenda_outline");
    expect(row).not.toHaveProperty("drive_account_sub");
    expect(typeof row.consent_confirmed_at).toBe("string");
    expect(m.logEvent).toHaveBeenCalledWith(json.meetingId, "started", expect.objectContaining({ by: "u1", layout: "v1" }));
    expect(m.noteInsert).not.toHaveBeenCalled();
  });

  it("an org that used Google Drive (doc_mode drive, a meeting folder, its own Drive account) starts the same way: no Google at all", async () => {
    m.driveAccount = { org_id: ORG, google_sub: "sub1", google_email: "drive@x.se", folder_id: "folder1", lost_at: null };
    expect((await call({ orgId: ORG, consent: true })).status).toBe(200);
    expectNoGoogle();
    expect(insertedRow()).toMatchObject({ doc_id: null, layout: "v1" });
  });

  it("a stale page's Doc options (agenda Doc, transcript tab, Skriv inte i protokollet, withDoc) are ignored; the template stays", async () => {
    m.profiles = [{ id: PROFILE_ID, org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: false }];
    const res = await call({ orgId: ORG, consent: true, agendaDocId: AGENDA_DOC, transcriptInDoc: true, docMode: "none", formatProfileId: PROFILE_ID });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ docUrl: "", agenda: false, warnings: [] });
    expectNoGoogle();
    expect(insertedRow()).toMatchObject({ doc_id: null, agenda_doc: false, layout: "format", format_profile_id: PROFILE_ID, ...outlineOf(VECKOMOTE) });
    expect(eventsOf("started")[0][2]).not.toHaveProperty("docMode");
  });

  it("401 without a session, 400 without consent or with a bad org id", async () => {
    m.user = null;
    expect((await call({ orgId: ORG, consent: true })).status).toBe(401);
    m.user = { id: "u1", email: "s@x.se" };
    expect((await call({ orgId: ORG })).status).toBe(400);
    expect((await call({ orgId: ORG, consent: "true" })).status).toBe(400);
    expect((await call({ orgId: "nope", consent: true })).status).toBe(400);
    // "Mål att ta upp" (todo #12): at most two goal ids, uuids only.
    expect((await call({ orgId: ORG, consent: true, goalIds: ["nope"] })).status).toBe(400);
    expect((await call({ orgId: ORG, consent: true, goalIds: "x" })).status).toBe(400);
    const id = "00000000-0000-4000-8000-00000000000a";
    expect((await call({ orgId: ORG, consent: true, goalIds: [id, id, id] })).status).toBe(400);
    expectNoWrites();
  });

  it("404 for an org the user cannot see, 403 for a non-member", async () => {
    m.getOrg.mockResolvedValue(null);
    expect((await call({ orgId: ORG, consent: true })).status).toBe(404);
    m.getOrg.mockResolvedValue({ id: ORG, name: "S", share_transcript: true, kind: "forening" });
    m.myRole.mockResolvedValue(null);
    expect((await call({ orgId: ORG, consent: true })).status).toBe(403);
    expectNoWrites();
  });

  it("409 when the org already has a live meeting, and creates nothing", async () => {
    m.active = [{ id: "live1" }];
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("already_live");
    expectNoWrites();
  });

  it("500 save_failed when the row can't be inserted; nothing logged", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.insert.mockResolvedValue({ error: { code: "XX000", message: "db down" } });
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("save_failed");
    expect(m.logEvent).not.toHaveBeenCalled();
    expect(m.guard).not.toHaveBeenCalled();
  });

  it("503 when the kill switch is on", async () => {
    m.killSwitch = true;
    expect((await call({ orgId: ORG, consent: true })).status).toBe(503);
    expectNoWrites();
  });

  it("still succeeds when only the event log write fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.logEvent.mockRejectedValue(new Error("x"));
    expect((await call({ orgId: ORG, consent: true })).status).toBe(200);
  });

  it("409 starter_busy when the user already has a live meeting in any org (Ruling 39), before anything is written", async () => {
    m.liveRows = () => [{ id: "other", started_at: ago(600) }];
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("starter_busy");
    expectNoWrites();
  });

  it("429 start_rate at 6 starts in the last hour", async () => {
    m.recentRows = () => Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, started_at: ago(3000 - i) }));
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("start_rate");
    expectNoWrites();
    m.recentRows = () => Array.from({ length: 5 }, (_, i) => ({ id: `m${i}`, started_at: ago(3000 - i) }));
    expect((await call({ orgId: ORG, consent: true })).status).toBe(200);
  });

  it("a start that loses the atomic re-check (guard_meeting_start_v2, 0027) is refused; the guard removed its row", async () => {
    m.guard.mockResolvedValue({ data: "starter_busy", error: null });
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("starter_busy");
    expect(m.guard).toHaveBeenCalledWith("guard_meeting_start_v2", { p_meeting_id: m.insert.mock.calls[0][0].id, p_max_per_hour: 6 });
    expect(m.logEvent).not.toHaveBeenCalled();
    m.guard.mockResolvedValue({ data: "start_rate", error: null });
    expect((await call({ orgId: ORG, consent: true })).status).toBe(429);
    // Another member's start in the org won the race (R2-I1).
    m.guard.mockResolvedValue({ data: "org_busy", error: null });
    const res2 = await call({ orgId: ORG, consent: true });
    expect([res2.status, (await res2.json()).error]).toEqual([409, "already_live"]);
    expect(m.logEvent).not.toHaveBeenCalled();
    expectNoGoogle();
  });

  it("a start the guard refuses writes no note rows", async () => {
    m.profiles = [{ id: "pdef", org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: true }];
    m.prevMeetings = [{ id: "prev1", org_id: ORG, is_test: false, status: "done", started_at: ago(86400) }];
    m.noteRows = [{ meeting_id: "prev1", id: "n1", section: "action", kind: "task", text: "Boka hall", owner: null, due: null, locked: false, deleted_by_human: false, done: false, position: 0 }];
    m.guard.mockResolvedValue({ data: "starter_busy", error: null });
    expect((await call({ orgId: ORG, consent: true })).status).toBe(409);
    expect(m.noteInsert).not.toHaveBeenCalled();
  });

  it("a database without 0027: falls back to the 0021 guard", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.guard
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "Could not find the function" } } as never)
      .mockResolvedValueOnce({ data: "ok", error: null });
    expect((await call({ orgId: ORG, consent: true })).status).toBe(200);
    expect(m.guard.mock.calls.map((c) => c[0])).toEqual(["guard_meeting_start_v2", "guard_meeting_start"]);
  });

  it("a video call is recorded as such (0058); a room meeting leaves the default", async () => {
    expect((await call({ orgId: ORG, consent: true, captureSource: "call" })).status).toBe(200);
    expect(insertedRow()).toMatchObject({ capture_source: "call" });
    expect((await call({ orgId: ORG, consent: true })).status).toBe(200);
    expect(insertedRow()).not.toHaveProperty("capture_source");
  });

  it("400 bad_request for a malformed agendaDocId, formatProfileId, formatKind, transcriptInDoc or docMode (the route still parses them)", async () => {
    for (const extra of [
      { agendaDocId: "short" },
      { agendaDocId: "../../etc/passwd/xxxxxxx" },
      { formatProfileId: "not-a-uuid" },
      { formatKind: "learned" },
      { transcriptInDoc: "yes" },
      { docMode: "drive" },
      { docMode: true },
    ]) {
      expect((await call({ orgId: ORG, consent: true, ...extra })).status, JSON.stringify(extra)).toBe(400);
    }
    expectNoWrites();
  });
});

describe("POST /api/meetings: templates in the in-app document (PR D)", () => {
  it("the org default Veckomöte: layout format, the skeleton's items as the outline, no Doc", async () => {
    m.profiles = [{ id: "pdef", org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: true }];
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ docUrl: "", agenda: false, carried: 0 });
    expectNoGoogle();
    expect(insertedRow()).toMatchObject({ doc_id: null, layout: "format", agenda_doc: false, format_profile_id: "pdef", section_ranges: {}, ...outlineOf(VECKOMOTE) });
    expect(eventsOf("started")[0][2]).toMatchObject({ layout: "format" });
  });

  it("an org without a format: Standard (topic-led), no outline", async () => {
    expect((await call({ orgId: ORG, consent: true })).status).toBe(200);
    expect(insertedRow()).toMatchObject({ layout: "v1", section_ranges: { app_topics: true }, format_profile_id: null });
    expect(insertedRow()).not.toHaveProperty("checkin_window");
    expect(m.noteInsert).not.toHaveBeenCalled();
  });

  it("formatProfileId of another org → 400 bad_format; of this org → used", async () => {
    m.profiles = [{ id: PROFILE_ID, org_id: "ffffffff-ffff-ffff-ffff-ffffffffffff", kind: "veckomote", profile: VECKOMOTE, is_default: true }];
    const res = await call({ orgId: ORG, consent: true, formatProfileId: PROFILE_ID });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_format");
    expectNoWrites();
    m.profiles = [{ id: PROFILE_ID, org_id: ORG, kind: "styrelseprotokoll", profile: STYRELSEPROTOKOLL, is_default: false }];
    expect((await call({ orgId: ORG, consent: true, formatProfileId: PROFILE_ID })).status).toBe(200);
    expect(insertedRow()).toMatchObject({ format_profile_id: PROFILE_ID, layout: "format", ...outlineOf(STYRELSEPROTOKOLL) });
  });

  it("an uploaded template (0093): used; once deleted (a stale ?mall=) → 400 bad_format, nothing written", async () => {
    const LEARNED = { ...VECKOMOTE, kind: "learned" as const, title: "Protokoll" };
    m.profiles = [{ id: PROFILE_ID, org_id: ORG, kind: "learned", profile: LEARNED, is_default: false }];
    m.templates = [{ format_profile_id: PROFILE_ID, deleted_at: "2026-12-01T10:00:00Z" }];
    const res = await call({ orgId: ORG, consent: true, formatProfileId: PROFILE_ID });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_format");
    expectNoWrites();
    m.templates = [{ format_profile_id: PROFILE_ID, deleted_at: null }];
    expect((await call({ orgId: ORG, consent: true, formatProfileId: PROFILE_ID })).status).toBe(200);
    expect(insertedRow()).toMatchObject({ format_profile_id: PROFILE_ID, layout: "format", ...outlineOf(LEARNED) });
    expectNoGoogle();
  });

  it("Tom: one open item, no Doc", async () => {
    expect((await call({ orgId: ORG, consent: true, formatKind: "tom" })).status).toBe(200);
    const row = insertedRow();
    expect(row.layout).toBe("format");
    expect(row.agenda_outline).toEqual([{ key: "ag-1", label: "Övriga punkter", role: "topic" }]);
    expectNoGoogle();
  });

  it("Mål att ta upp: a ticked goal (title re-read from org_goals) is a topic item of the outline; Standard ignores it", async () => {
    GOAL_ROWS[0].org_id = ORG;
    m.profiles = [{ id: "pdef", org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: true }];
    const goalId = GOAL_ROWS[0].id;
    const unknown = "00000000-0000-4000-8000-0000000000b2";
    expect((await call({ orgId: ORG, consent: true, goalIds: [goalId, unknown] })).status).toBe(200);
    const withGoal = withGoalItems(VECKOMOTE, ["Ny lokal för styrelsen"]);
    expect(insertedRow()).toMatchObject(outlineOf(withGoal));
    const labels = (insertedRow().agenda_outline as { label: string; role: string }[]).filter((i) => i.label === "Mål: Ny lokal för styrelsen");
    expect(labels).toEqual([{ key: expect.any(String), label: "Mål: Ny lokal för styrelsen", role: "topic" }]);
    expect(insertedRow().agenda_outline).toHaveLength(skeletonOutline(VECKOMOTE).length + 1);
    // The stored format is untouched.
    expect(VECKOMOTE.fixedAgendaItems.some((i) => i.key.startsWith("goal-"))).toBe(false);

    m.profiles = [];
    expect((await call({ orgId: ORG, consent: true, goalIds: [goalId] })).status).toBe(200);
    expect(insertedRow()).toMatchObject({ layout: "v1", section_ranges: { app_topics: true } });
  });

  it("Styrelseprotokoll with required items (stadgar): merged into the outline (§6 Val av justerare's role kept)", async () => {
    const profile = { ...STYRELSEPROTOKOLL, requiredItems: ["Val av justerare", "Fråga om mötets behöriga utlysande"] };
    m.profiles = [{ id: PROFILE_ID, org_id: ORG, kind: "styrelseprotokoll", profile, is_default: true }];
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(200);
    expect((await res.json()).warnings).toEqual([]);
    const row = insertedRow();
    expect(row).toMatchObject(outlineOf(profile));
    // 8 fixed + 1 merged required item; its own "Övriga frågor" is the one catch-all (no "Övriga punkter").
    expect(row.agenda_outline).toHaveLength(9);
    expect(row.agenda_roles["ag-7"]).toBe("other");
    expect((row.agenda_outline as { label: string }[]).map((i) => i.label)).not.toContain("Övriga punkter");
    expect((row.agenda_outline as { label: string }[]).map((i) => i.label)).toContain("Fråga om mötets behöriga utlysande");
  });

  it("formatKind uses (or creates) a non-default standard row, without changing the org default", async () => {
    const res = await call({ orgId: ORG, consent: true, formatKind: "veckomote" });
    expect(res.status).toBe(200);
    expect(m.profileInsert).toHaveBeenCalledWith({ org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: false });
    // Inserted without it, set after the guard.
    expect(insertedRow().format_profile_id).toBeNull();
    expect(insertedRow()).toMatchObject({ layout: "format", ...outlineOf(VECKOMOTE) });
    expect(m.meetingUpdate).toHaveBeenCalledWith({ format_profile_id: "std1" }, insertedRow().id);
    // A matching row exists: reused, nothing inserted.
    m.insert.mockClear();
    m.profileInsert.mockClear();
    m.meetingUpdate.mockClear();
    m.profiles = [{ id: "stdOld", org_id: ORG, kind: "veckomote", profile: JSON.parse(JSON.stringify(VECKOMOTE)), is_default: false }];
    expect((await call({ orgId: ORG, consent: true, formatKind: "veckomote" })).status).toBe(200);
    expect(m.profileInsert).not.toHaveBeenCalled();
    expect(m.meetingUpdate).toHaveBeenCalledWith({ format_profile_id: "stdOld" }, insertedRow().id);
  });

  it("formatKind: a refused start creates no format row; a failing one undoes the start", async () => {
    m.guard.mockResolvedValue({ data: "start_rate", error: null });
    expect((await call({ orgId: ORG, consent: true, formatKind: "veckomote" })).status).toBe(429);
    expect(m.profileInsert).not.toHaveBeenCalled();
    m.guard.mockResolvedValue({ data: "ok", error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.profileInsert.mockImplementation(() => {
      throw new Error("db down");
    });
    m.del.mockClear();
    const res = await call({ orgId: ORG, consent: true, formatKind: "veckomote" });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("save_failed");
    expect(m.del).toHaveBeenCalledWith(m.insert.mock.calls.at(-1)![0].id);
  });
});

describe("POST /api/meetings: Från förra veckan straight into the document (PR D)", () => {
  const task = (id: string, o: Record<string, unknown> = {}) => ({
    meeting_id: "prev1",
    id,
    section: "action",
    kind: "task",
    text: `Uppgift ${id}`,
    owner: null,
    due: null,
    locked: false,
    deleted_by_human: false,
    done: false,
    copy_of: null,
    last_rendered_text: "x",
    range_name: "r",
    position: 0,
    ...o,
  });
  beforeEach(() => {
    m.profiles = [{ id: "pdef", org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: true }];
  });

  it("a previous meeting the starter may not see carries nothing (the meetings rule, 0096 review)", async () => {
    m.prevMeetings = [{ id: "prev1", org_id: ORG, is_test: false, status: "done", started_at: ago(7 * 86400) }];
    m.noteRows = [task("n1", { owner: "Kalle Fiktiv" })];
    m.canSee.mockResolvedValue({ data: false, error: null });
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(200);
    expect((await res.json()).carried).toBe(0);
    expect(m.noteInsert).not.toHaveBeenCalled();
    expect(m.canSee).toHaveBeenCalledWith({ p_user: "u1", p_meeting_id: "prev1" });
  });

  it("the previous done meeting's open tasks (c1, c2) under the followup item; no Doc read or written", async () => {
    m.prevMeetings = [
      { id: "prev0", org_id: ORG, is_test: false, status: "done", started_at: ago(30 * 86400) },
      { id: "prev1", org_id: ORG, is_test: false, status: "done", started_at: ago(7 * 86400) },
      { id: "test1", org_id: ORG, is_test: true, status: "done", started_at: ago(86400) },
    ];
    m.noteRows = [
      task("n1", { owner: "Kalle Fiktiv" }),
      task("n2", { owner: "Lisa Påhittad" }),
      task("n3", { done: true }),
      task("n1-t", { copy_of: "n1", anchor: "tasks" }),
      task("n9", { meeting_id: "test1" }),
    ];
    m.people = [
      { id: "pk", name: "Kalle Fiktiv", role: "Kassör", org_id: ORG },
      { id: "pl", name: "Lisa Påhittad", role: "Ordförande", org_id: ORG },
    ];
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.carried).toBe(2);
    const inserted = m.noteInsert.mock.calls[0][0] as Record<string, unknown>[];
    // Grouped by role label: Kassör before Ordförande. Only the carried rows: no info cells (no Doc).
    expect(inserted.map((r) => [r.id, r.carried_from_meeting, r.carried_from_id, r.anchor, r.meeting_id, r.range_name])).toEqual([
      ["c1", "prev1", "n1", followupKey(), json.meetingId, null],
      ["c2", "prev1", "n2", followupKey(), json.meetingId, null],
    ]);
    expect(inserted.find((r) => r.id === "c1")?.owner_person_id).toBe("pk");
    expect(m.noteUpdate).not.toHaveBeenCalled();
    expectNoGoogle();
    expect(eventsOf("followup_prefilled")[0][2]).toEqual({ count: 2, adopted: 0, rendered: true, from: "meeting" });
  });

  it("a failing pre-fill never fails the start", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.prevMeetings = [{ id: "prev1", org_id: ORG, is_test: false, status: "done", started_at: ago(86400) }];
    m.noteRows = [task("n1")];
    m.noteInsert.mockImplementation(() => {
      throw new Error("db down");
    });
    const res = await call({ orgId: ORG, consent: true });
    expect(res.status).toBe(200);
    expect((await res.json()).carried).toBe(0);
  });

  it("Standard and Tom have no followup item: nothing carried, nothing read", async () => {
    m.profiles = [];
    m.prevMeetings = [{ id: "prev1", org_id: ORG, is_test: false, status: "done", started_at: ago(86400) }];
    m.noteRows = [task("n1")];
    expect((await (await call({ orgId: ORG, consent: true })).json()).carried).toBe(0);
    expect((await (await call({ orgId: ORG, consent: true, formatKind: "tom" })).json()).carried).toBe(0);
    expect(m.noteInsert).not.toHaveBeenCalled();
    expect(m.queries.some((q) => q.table === "note_items")).toBe(false);
  });

  it("a Testmöte pulls only from Testmöten (answer 7)", async () => {
    m.prevMeetings = [{ id: "real1", org_id: ORG, is_test: false, status: "done", started_at: ago(86400) }];
    m.noteRows = [task("n1", { meeting_id: "real1" })];
    const r = await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "s@x.se" }, ORG, "test_started", { formatKind: "veckomote", isTest: true });
    expect(r).toMatchObject({ ok: true, carried: 0 });
    expect(insertedRow().is_test).toBe(true);
    expect(m.noteInsert).not.toHaveBeenCalled();
    expect(eventsOf("test_started")).toHaveLength(1);
  });

  it("the fictional club's Testmöte (testFixture): marked test_fixture, carries only from such Testmöten, with the fixture's people (no people rows read, no owner ids)", async () => {
    m.prevMeetings = [
      { id: "plainTest", org_id: ORG, is_test: true, status: "done", started_at: ago(3600) },
      { id: "fixtureTest", org_id: ORG, is_test: true, status: "done", started_at: ago(7200), test_fixture: true },
    ];
    m.noteRows = [task("n1", { meeting_id: "fixtureTest", owner: "Karin Ek", owner_person_id: "real-person" } as never), task("n2", { meeting_id: "plainTest" })];
    m.people = [{ id: "real-person", name: "Karin Ek", role: "Ordförande", org_id: ORG }];
    const r = await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "s@x.se" }, ORG, "test_started", { formatKind: "veckomote", isTest: true, testFixture: true });
    expect(r).toMatchObject({ ok: true });
    expect(insertedRow()).toMatchObject({ is_test: true, test_fixture: true });
    expect(m.queries.some((q) => q.table === "people" && q.op === "select")).toBe(false);
    const carried = (m.noteInsert.mock.calls.flatMap((c) => c[0]) as { carried_from_meeting?: string; owner_person_id?: string | null }[]);
    expect(carried.length).toBeGreaterThan(0);
    for (const row of carried) {
      expect(row.carried_from_meeting).toBe("fixtureTest");
      expect(row.owner_person_id ?? null).toBeNull();
    }
    // A plain Testmöte is never marked (the route alone sets the flag).
    await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "s@x.se" }, ORG, "test_started", { formatKind: "veckomote", isTest: true });
    expect(insertedRow()).not.toHaveProperty("test_fixture");
  });

  it("test_started without isTest defaults to is_test true; started to false", async () => {
    await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "s@x.se" }, ORG, "test_started");
    expect(insertedRow().is_test).toBe(true);
    await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "s@x.se" }, ORG, "started");
    expect(insertedRow().is_test).toBe(false);
  });

  describe("from an imported protocol (regression: an empty item at a real förening's start)", () => {
    // Fictional data: the only earlier meeting was abandoned with nothing saved, and the
    // förening's latest minutes are an imported protocol.
    const PROTO = "0b9e6a52-3f1c-4d7e-9a51-2f6c8d4e1a77";
    const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10);
    const setup = (audience: string | null) => {
      m.prevMeetings = [{ id: "gone", org_id: ORG, is_test: false, status: "abandoned", started_at: ago(7 * 86400) }];
      m.protocols = [
        { id: PROTO, org_id: ORG, meeting_date: daysAgo(19), audience },
        { id: "older", org_id: ORG, meeting_date: daysAgo(40), audience },
      ];
      const item = (position: number, kind: string, text: string, owner: string | null, done: boolean | null) => ({ protocol_id: PROTO, org_id: ORG, position, kind, text, owner, done });
      m.historyItems = [
        item(1, "task", "Boka banan", "Kalle Fiktiv", null),
        item(2, "task", "Skicka fakturan", "Lisa Påhittad", true),
        item(4, "task", "Beställa bollar", null, false),
      ];
      m.people = [{ id: "pk", name: "Kalle Fiktiv", role: "Kassör", org_id: ORG }];
    };
    const treeOn = () => {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Styrelsen", share_transcript: true, kind: "forening", groups_enabled: true });
      m.planForetag.mockReset().mockResolvedValue({ ok: true, plan: { groupId: null, private: false, attendees: [], customerId: null, eventTitle: null, viewers: new Set(["u1"]), members: [] } });
    };

    it("carries the protocol's open tasks, all open (never marked done)", async () => {
      setup("org");
      const res = await call({ orgId: ORG, consent: true });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.carried).toBe(2);
      const inserted = m.noteInsert.mock.calls[0][0] as Record<string, unknown>[];
      expect(inserted.map((r) => [r.text, r.owner, r.carried_from_meeting, r.carried_from_id, r.anchor, r.done, r.meeting_id === json.meetingId])).toEqual([
        ["Beställa bollar", null, PROTO, "h4", followupKey(), false, true],
        ["Boka banan", "Kalle Fiktiv", PROTO, "h1", followupKey(), false, true],
      ]);
      expect(m.logEvent).toHaveBeenCalledWith(json.meetingId, "followup_prefilled", expect.objectContaining({ count: 2, from: "import" }));
      expectNoGoogle();
    });

    it("a protocol the starter's own client can't read (their audience) is never carried (0096 review)", async () => {
      setup("org");
      m.userReads = () => false;
      const res = await call({ orgId: ORG, consent: true });
      expect(res.status).toBe(200);
      expect((await res.json()).carried).toBe(0);
      expect(m.noteInsert).not.toHaveBeenCalled();
    });

    it("tree on: protocols every member can't read (no audience, Bara admins, Bara jag) are never carried", async () => {
      setup(null);
      m.protocols.push({ id: "adm", org_id: ORG, meeting_date: daysAgo(10), audience: "admins" }, { id: "me", org_id: ORG, meeting_date: daysAgo(9), audience: "me" });
      treeOn();
      const res = await call({ orgId: ORG, consent: true });
      expect(res.status).toBe(200);
      expect((await res.json()).carried).toBe(0);
      expect(m.noteInsert).not.toHaveBeenCalled();
      const asked = m.queries.filter((q) => q.table === "history_protocols");
      expect(asked.map((q) => q.filters.find(([op]) => op === "or")?.[2])).toEqual(["audience.eq.org"]);
    });

    it("tree on, imports set to every member (Alla): carried", async () => {
      setup("org");
      treeOn();
      expect((await (await call({ orgId: ORG, consent: true })).json()).carried).toBe(2);
      const inserted = m.noteInsert.mock.calls[0][0] as Record<string, unknown>[];
      expect(inserted.map((r) => r.carried_from_id)).toEqual(["h4", "h1"]);
    });

    it("tree on: never into a group's meeting (the protocols are the whole org's)", async () => {
      setup("org");
      treeOn();
      m.planForetag.mockResolvedValue({ ok: true, plan: { groupId: "99999999-8888-4777-8666-555555555555", private: false, attendees: [], customerId: null, eventTitle: null, viewers: new Set(["u1"]), members: [] } });
      expect((await (await call({ orgId: ORG, consent: true, groupId: "99999999-8888-4777-8666-555555555555" })).json()).carried).toBe(0);
      expect(m.queries.some((q) => q.table === "history_protocols")).toBe(false);
    });

    it("tree on: a Privat möte carries nothing in", async () => {
      setup("org");
      treeOn();
      m.planForetag.mockResolvedValue({ ok: true, plan: { groupId: null, private: true, attendees: [], customerId: null, eventTitle: null, viewers: new Set(["u1"]), members: [] } });
      expect((await (await call({ orgId: ORG, consent: true, private: true })).json()).carried).toBe(0);
      expect(m.noteInsert).not.toHaveBeenCalled();
    });

    it("tree off: an old import (no audience) is every member's, so it is carried", async () => {
      setup(null);
      expect((await (await call({ orgId: ORG, consent: true })).json()).carried).toBe(2);
    });

    it("a Testmöte never draws from the förening's imported minutes", async () => {
      setup("org");
      const r = await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "s@x.se" }, ORG, "test_started", { formatKind: "veckomote", isTest: true });
      expect(r.ok).toBe(true);
      expect(m.queries.some((q) => q.table === "history_protocols")).toBe(false);
    });
  });
});

describe("POST /api/meetings in a Privat space (0045)", () => {
  const CTX = "cccccccc-0000-4000-8000-000000000001";
  beforeEach(() => {
    m.getOrg.mockResolvedValue({ id: ORG, name: "Privat", kind: "privat", share_transcript: false });
    m.contexts = [{ id: CTX, org_id: ORG, name: "TDDE15" }];
  });

  it("Enkel and topic-led like Standard (no outline), never a Doc, even when a stale page asks for one (withDoc)", async () => {
    m.profiles = [{ id: "pdef", org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: true }];
    const res = await call({ orgId: ORG, consent: true, contextId: CTX, withDoc: true, formatKind: "veckomote" });
    expect(res.status).toBe(200);
    expect((await res.json()).docUrl).toBe("");
    expectNoGoogle();
    expect(insertedRow()).toMatchObject({ doc_id: null, layout: "v1", context_id: CTX, format_profile_id: null });
    // The per-meeting flag (lib/notes/topics.ts APP_TOPICS_KEY): only new recordings carry it.
    expect(insertedRow().section_ranges).toEqual({ app_topics: true });
    expect(insertedRow()).not.toHaveProperty("agenda_outline");
    expect(m.profileInsert).not.toHaveBeenCalled();
  });

  it("a context of this space is required", async () => {
    const res = await call({ orgId: ORG, consent: true, docMode: "none" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_context");
    expectNoWrites();
  });
});

describe("POST /api/meetings in a Företag (0050)", () => {
  const GROUP = "99999999-8888-4777-8666-555555555555";
  const plan = (over: Record<string, unknown> = {}) => ({
    ok: true,
    plan: {
      groupId: GROUP,
      private: false,
      attendees: [{ userId: "u1", source: "starter" }],
      customerId: "cust1",
      eventTitle: "Kundmöte Acme",
      viewers: new Set(["u1", "u3"]),
      members: [],
      ...over,
    },
  });
  beforeEach(() => {
    m.getOrg.mockResolvedValue({ id: ORG, name: "Testbolag", kind: "foretag", share_transcript: true, meeting_folder_id: "shared-folder" });
    m.memberEmails.mockResolvedValue([
      { userId: "u1", email: "starter@x.se", role: "admin" },
      { userId: "u2", email: "b@x.se", role: "member" },
      { userId: "u3", email: "c@x.se", role: "member" },
    ]);
    m.planForetag.mockReset().mockResolvedValue(plan());
    m.saveAttendees.mockReset().mockResolvedValue(undefined);
  });

  it("no template sent: Standard (never the förening-style org default); the group, customer, event title and attendees kept; no Doc", async () => {
    m.profiles = [{ id: "pdef", org_id: ORG, kind: "veckomote", profile: VECKOMOTE, is_default: true }];
    const res = await call({ orgId: ORG, consent: true, groupId: GROUP, private: false });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(m.planForetag).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG, groupId: GROUP, private: false, readCalendar: true }));
    expect(json.title).toMatch(/Kundmöte Acme/);
    expectNoGoogle();
    expect(insertedRow()).toMatchObject({ group_id: GROUP, private: false, context_id: "cust1", layout: "v1", section_ranges: { app_topics: true } });
    expect(m.saveAttendees).toHaveBeenCalledWith(json.meetingId, [{ userId: "u1", source: "starter" }]);
  });

  it("the template picked on the Nästa möte card: that format's outline; nothing about a Doc is kept", async () => {
    const res = await call({ orgId: ORG, consent: true, groupId: GROUP, private: false, formatKind: "veckomote", agendaDocId: "agendaDoc12345", transcriptInDoc: true });
    expect(res.status).toBe(200);
    expectNoGoogle();
    expect(insertedRow()).toMatchObject({ group_id: GROUP, private: false, layout: "format", agenda_doc: false, doc_id: null, ...outlineOf(VECKOMOTE) });
  });

  it("a Testmöte stays Enkel, whatever format it is sent, with the tree on or off", async () => {
    for (const groups_enabled of [true, false]) {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Testbolag", kind: "foretag", groups_enabled, share_transcript: true });
      const res = await startMeeting(await createSupabaseServerClient(), { id: "u1", email: "starter@x.se" }, ORG, "test_started", { formatKind: "veckomote", isTest: true });
      expect(res.ok).toBe(true);
      expect(insertedRow()).toMatchObject({ layout: "v1", is_test: true, section_ranges: { app_topics: true } });
    }
    expectNoGoogle();
  });

  it("a template of another org: 400, nothing written", async () => {
    const res = await call({ orgId: ORG, consent: true, groupId: GROUP, formatProfileId: "11111111-2222-4333-8444-555555555555" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_format");
    expectNoWrites();
  });

  it("a Privat möte and Hela företaget are passed through", async () => {
    m.planForetag.mockResolvedValue(plan({ groupId: null, private: true, viewers: new Set(["u1"]) }));
    const res = await call({ orgId: ORG, consent: true, groupId: null, private: true });
    expect(res.status).toBe(200);
    expect(m.planForetag).toHaveBeenCalledWith(expect.objectContaining({ groupId: null, private: true }));
    expect(insertedRow()).toMatchObject({ group_id: null, private: true });
  });

  it("a customer's meeting carries only that customer's earlier tasks in", async () => {
    m.planForetag.mockResolvedValue(plan({ groupId: null }));
    m.prevMeetings = [{ id: "prev1", org_id: ORG, is_test: false, status: "done", started_at: ago(86400) }];
    expect((await call({ orgId: ORG, consent: true, formatKind: "veckomote" })).status).toBe(200);
    const prevQuery = m.queries.find((q) => q.table === "meetings" && has(q, "eq", "is_test"));
    expect(prevQuery && val(prevQuery, "context_id")).toBe("cust1");
    expect(m.queries.some((q) => q.table === "history_protocols")).toBe(false);
  });

  it("a group not in the company: 400, nothing written", async () => {
    m.planForetag.mockResolvedValue({ ok: false, error: "bad_group" });
    const res = await call({ orgId: ORG, consent: true, groupId: GROUP });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_group");
    expectNoWrites();
  });

  it("another meeting running in the company doesn't block a start (several at once)", async () => {
    m.active = [{ id: "other-live" }];
    const res = await call({ orgId: ORG, consent: true, groupId: GROUP });
    expect(res.status).toBe(200);
  });

  it("a malformed group id or private flag: 400", async () => {
    expect((await call({ orgId: ORG, consent: true, groupId: "nope" })).status).toBe(400);
    expect((await call({ orgId: ORG, consent: true, private: "yes" })).status).toBe(400);
  });

  it("a förening never plans a Företag start", async () => {
    m.getOrg.mockResolvedValue({ id: ORG, name: "Styrelsen", share_transcript: true, kind: "forening" });
    expect((await call({ orgId: ORG, consent: true, groupId: GROUP })).status).toBe(200);
    expect(m.planForetag).not.toHaveBeenCalled();
    expect(insertedRow().group_id).toBeUndefined();
  });

  describe("Kunder is off for every org (PR E), whatever orgs.customers_enabled says", () => {
    beforeEach(() => m.customerForEvent.mockReset().mockResolvedValue("cust9"));

    it("a company with the tree on passes the switch to the plan", async () => {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Testbolag", kind: "foretag", groups_enabled: true, customers_enabled: false, share_transcript: true });
      expect((await call({ orgId: ORG, consent: true, groupId: GROUP, calendarEventId: "ev1" })).status).toBe(200);
      expect(m.planForetag).toHaveBeenCalledWith(expect.objectContaining({ customers: false, readCalendar: true, calendarEventId: "ev1" }));
      expect(m.customerForEvent).not.toHaveBeenCalled();
    });

    it("Kunder is gone (PR E): a company with the old switch on links no customer", async () => {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Testbolag", kind: "foretag", groups_enabled: false, customers_enabled: true, share_transcript: true });
      expect((await call({ orgId: ORG, consent: true, calendarEventId: "ev1" })).status).toBe(200);
      expect(m.planForetag).not.toHaveBeenCalled();
      expect(m.customerForEvent).not.toHaveBeenCalled();
      expect((insertedRow() as { context_id?: string | null }).context_id ?? null).toBeNull();
    });

    it("Kunder is gone (PR E): a förening with the old switch on links no customer either", async () => {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Föreningen", kind: "forening", groups_enabled: false, customers_enabled: true, share_transcript: true });
      expect((await call({ orgId: ORG, consent: true, calendarEventId: "ev1" })).status).toBe(200);
      expect(m.customerForEvent).not.toHaveBeenCalled();
      expect((insertedRow() as { context_id?: string | null }).context_id ?? null).toBeNull();
    });

    it("a company with the tree on and the old switch on passes customers: false to the plan", async () => {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Testbolag", kind: "foretag", groups_enabled: true, customers_enabled: true, share_transcript: true });
      expect((await call({ orgId: ORG, consent: true, groupId: GROUP, calendarEventId: "ev1" })).status).toBe(200);
      expect(m.planForetag).toHaveBeenCalledWith(expect.objectContaining({ customers: false }));
      expect(m.customerForEvent).not.toHaveBeenCalled();
    });
  });

  describe("a förening with groups (0054)", () => {
    beforeEach(() => {
      m.getOrg.mockResolvedValue({ id: ORG, name: "Föreningen", kind: "forening", groups_enabled: true, share_transcript: true, meeting_folder_id: "shared-folder" });
      m.planForetag.mockResolvedValue(plan({ customerId: null, eventTitle: null }));
    });

    it("plans the group without the calendar or a customer; the format stays; no Doc", async () => {
      const res = await call({ orgId: ORG, consent: true, groupId: GROUP, private: false, formatKind: "veckomote" });
      expect(res.status).toBe(200);
      expect(m.planForetag).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP, private: false, readCalendar: false, calendarEventId: null, attendeeIds: [] }));
      expectNoGoogle();
      expect(insertedRow()).toMatchObject({ group_id: GROUP, private: false, context_id: null, layout: "format", ...outlineOf(VECKOMOTE) });
    });

    it("a stale agenda Doc for a group's meeting is dropped, never refused (no Doc to restrict)", async () => {
      const res = await call({ orgId: ORG, consent: true, agendaDocId: AGENDA_DOC, groupId: GROUP });
      expect(res.status).toBe(200);
      expectNoGoogle();
      expect(insertedRow()).toMatchObject({ group_id: GROUP, agenda_doc: false, doc_id: null });
    });

    it("still one running meeting per förening", async () => {
      m.active = [{ id: "other-live" }];
      expect((await call({ orgId: ORG, consent: true, groupId: GROUP })).status).toBe(409);
    });

    it("who it is for (group, Privat möte) stays exactly as chosen, whatever stale Doc options come along", async () => {
      m.planForetag.mockResolvedValue(plan({ groupId: GROUP, private: true, customerId: null, eventTitle: null }));
      const res = await call({ orgId: ORG, consent: true, docMode: "none", groupId: GROUP, private: true, agendaDocId: AGENDA_DOC });
      expect(res.status).toBe(200);
      expect(m.planForetag).toHaveBeenCalledWith(expect.objectContaining({ groupId: GROUP, private: true }));
      expectNoGoogle();
      expect(insertedRow()).toMatchObject({ group_id: GROUP, private: true, doc_id: null });
    });
  });
});
