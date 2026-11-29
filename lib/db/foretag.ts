import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { GroupRow } from "@/lib/foretag/tree";

// Företag (0050) data access. Client calls run as the signed-in user (RLS and the admin functions
// decide); the service-role calls are for the server's start and summary paths only.

type Db = SupabaseClient;

function fail(what: string, error: { message: string }): never {
  throw new Error(`foretag: ${what}: ${error.message}`);
}

/**
 * People-tree writes take one lock per org (lock_people_tree). An unlink racing a box move on the
 * same head can still deadlock (40P01): Postgres rolls one side back and nothing is half-written,
 * so the loser is simply run once more after a short random pause.
 */
async function treeRpc(db: Db, fn: string, args: Record<string, unknown>) {
  const first = await db.rpc(fn, args);
  if ((first.error as { code?: string } | null)?.code !== "40P01") return first;
  await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
  return db.rpc(fn, args);
}

export async function listGroups(db: Db, orgId: string): Promise<GroupRow[]> {
  const [groups, heads] = await Promise.all([
    db.from("groups").select("id, name, parent_group_id, depth, position, archived_at, head_person_id").eq("org_id", orgId).order("depth").order("position"),
    // 0075: every head of each team (a box), oldest first.
    db.from("group_heads").select("group_id, person_id, groups!inner(org_id)").eq("groups.org_id", orgId).order("created_at").order("person_id"),
  ]);
  if (groups.error) fail("groups", groups.error);
  if (heads.error) fail("group heads", heads.error);
  const byGroup = new Map<string, string[]>();
  for (const h of (heads.data ?? []) as { group_id: string; person_id: string }[]) byGroup.set(h.group_id, [...(byGroup.get(h.group_id) ?? []), h.person_id]);
  return ((groups.data ?? []) as GroupRow[]).map((g) => (byGroup.has(g.id) ? { ...g, head_ids: byGroup.get(g.id) } : g));
}

/** Create (no id) or rename / move a group. False when refused (not admin, bad name, bad parent, cycle). */
export async function saveGroup(db: Db, orgId: string, input: { id?: string | null; name: string; parentId: string | null }): Promise<boolean> {
  const { data, error } = await db.rpc("set_group", { p_org_id: orgId, p_id: input.id ?? null, p_name: input.name.trim(), p_parent: input.parentId });
  if (error) {
    // The tree trigger's refusals (cycle, other company) and a name taken (unique index).
    if (error.code === "22023" || error.code === "23505") return false;
    fail("set_group", error);
  }
  return data !== null;
}

export type ManagerResult = "ok" | "forbidden" | "invalid" | "not_placed" | "cycle" | "has_reports";
type ManagerTo = { manager: string } | "top" | "none";
const managerArgs = (to: ManagerTo) => ({ p_mode: typeof to === "string" ? to : "manager", p_manager_id: typeof to === "string" ? null : to.manager });
function managerResult(what: string, data: unknown, error: { code?: string; message: string } | null): ManagerResult {
  if (error) {
    // The tree trigger's own refusals (a cycle, too deep), should the function's check ever miss one.
    if (error.code === "22023") return "cycle";
    fail(what, error);
  }
  return (["ok", "forbidden", "invalid", "not_placed", "cycle", "has_reports"] as const).find((r) => r === data) ?? "invalid";
}

/** 0062: "Rapporterar till" for a person row. `manager`: a person id; "top": no manager; "none": out of the tree. */
export async function setManager(db: Db, personId: string, to: ManagerTo): Promise<ManagerResult> {
  const { data, error } = await treeRpc(db, "set_manager", { p_person_id: personId, ...managerArgs(to) });
  return managerResult("set_manager", data, error);
}

export type CoHeadResult = "ok" | "forbidden" | "invalid" | "not_placed" | "cycle" | "has_reports" | "last_head" | "bad_team";
function coHeadResult(what: string, data: unknown, error: { code?: string; message: string } | null): CoHeadResult {
  if (error) {
    // group_heads_check (0075): not a person of the team's org, or the team is archived.
    if (error.code === "22023") return "bad_team";
    fail(what, error);
  }
  return (["ok", "forbidden", "invalid", "not_placed", "cycle", "has_reports", "last_head"] as const).find((r) => r === data) ?? "invalid";
}

/** Does this person co-lead a box (0075)? Read as the caller (RLS: the org's members). */
export async function isCoHead(db: Db, personId: string): Promise<boolean> {
  const { data } = await db.from("group_heads").select("group_id").eq("person_id", personId).maybeSingle();
  const team = (data as { group_id: string } | null)?.group_id;
  if (!team) return false;
  const { count } = await db.from("group_heads").select("person_id", { count: "exact", head: true }).eq("group_id", team);
  return (count ?? 0) >= 2;
}

/** 0075 "Leder tillsammans med": `personId` co-leads with `withId` (one box, one team). */
export async function setCoHead(db: Db, personId: string, withId: string): Promise<CoHeadResult> {
  const { data, error } = await treeRpc(db, "set_co_head", { p_person_id: personId, p_with_id: withId });
  return coHeadResult("set_co_head", data, error);
}

/** 0075 "Lämna": stop co-leading (the others keep the box). The last head can't. */
export async function leaveCoHead(db: Db, personId: string): Promise<CoHeadResult> {
  const { data, error } = await treeRpc(db, "leave_co_head", { p_person_id: personId });
  return coHeadResult("leave_co_head", data, error);
}

/** 0062: the same for a member account without a person row: its row and the line in one transaction. */
export async function setAccountManager(db: Db, orgId: string, userId: string, name: string, to: ManagerTo): Promise<ManagerResult> {
  const { data, error } = await treeRpc(db, "set_account_manager", { p_org_id: orgId, p_user_id: userId, p_name: name, ...managerArgs(to) });
  return managerResult("set_account_manager", data, error);
}

/** 0062: save card positions on the canvas (admins; the database decides). False when refused. */
export async function savePeopleCanvas(db: Db, orgId: string, positions: { id: string; x: number; y: number }[]): Promise<boolean> {
  const { data, error } = await db.rpc("set_people_canvas", { p_org_id: orgId, p_positions: positions });
  if (error) {
    if (error.code === "22023") return false;
    fail("set_people_canvas", error);
  }
  return typeof data === "number";
}

export type AddPersonResult = { ok: true; id: string } | { ok: false; reason: "forbidden" | "invalid" | "duplicate" | "taken" };

/** 0062 "Lägg till person": a person row (add_board_person, 0035: name, role, e-mail and its invite link). */
export async function addPerson(db: Db, orgId: string, input: { name: string; role: string; email: string }): Promise<AddPersonResult> {
  const { data, error } = await db.rpc("add_board_person", { p_org_id: orgId, p_name: input.name, p_role: input.role, p_email: input.email, p_member_user_id: null });
  if (error) fail("add_board_person", error);
  const r = data as { result: string; id?: string };
  return r.result === "ok" && r.id ? { ok: true, id: r.id } : { ok: false, reason: (r.result as "forbidden") ?? "invalid" };
}

export async function archiveGroup(db: Db, groupId: string): Promise<boolean> {
  const { data, error } = await treeRpc(db, "archive_group", { p_id: groupId });
  if (error) fail("archive_group", error);
  return data === true;
}

export async function placePerson(db: Db, personId: string, groupId: string | null): Promise<boolean> {
  const { data, error } = await treeRpc(db, "set_person_group", { p_person_id: personId, p_group_id: groupId });
  if (error) fail("set_person_group", error);
  return data === true;
}

/** Place a member account (its person row made when missing, named `name`). */
export async function placeMember(db: Db, orgId: string, userId: string, groupId: string | null, name: string): Promise<boolean> {
  const { data, error } = await treeRpc(db, "place_member", { p_org_id: orgId, p_user_id: userId, p_group_id: groupId, p_name: name });
  if (error) {
    if (error.code === "23505") return false;
    fail("place_member", error);
  }
  return data !== null;
}

export type CreateForetagResult = { ok: true; id: string } | { ok: false; reason: "invalid" };

/** A new company (service role; the caller checked the allow-list). */
export async function createForetag(userId: string, name: string, rootName: string, personName: string): Promise<CreateForetagResult> {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 100) return { ok: false, reason: "invalid" };
  const { data, error } = await supabaseAdmin().rpc("create_foretag", { p_user: userId, p_name: trimmed, p_root_name: rootName, p_person_name: personName });
  if (error) fail("create_foretag", error);
  return { ok: true, id: data as string };
}

/** The accounts that can see a meeting (service role). */
export async function viewerIds(meetingId: string): Promise<string[]> {
  const { data, error } = await supabaseAdmin().rpc("foretag_viewer_ids", { p_meeting_id: meetingId });
  if (error) fail("viewer ids", error);
  return (data ?? []) as string[];
}

/** The accounts that will see a meeting not written yet (service role; the Doc's share list). */
export async function audienceIds(orgId: string, groupId: string | null, priv: boolean, startedBy: string, attendees: string[]): Promise<string[]> {
  const { data, error } = await supabaseAdmin().rpc("foretag_audience_ids", {
    p_org: orgId,
    p_group: groupId,
    p_private: priv,
    p_started_by: startedBy,
    p_attendees: attendees,
  });
  if (error) fail("audience ids", error);
  return (data ?? []) as string[];
}

/** A Företag meeting's tasks for owners who can't see it, held for approval (service role). `owners`: each task's resolved owner. */
export async function createTaskHandoffs(meetingId: string, owners: { item_id: string; person_id: string; text?: string }[]): Promise<number> {
  const { data, error } = await supabaseAdmin().rpc("create_task_handoffs", { p_meeting_id: meetingId, p_owners: owners });
  if (error) fail("create handoffs", error);
  return (data as number) ?? 0;
}

export interface HandoffRow {
  id: string;
  org_id: string;
  meeting_id: string;
  item_id: string;
  owner_person_id: string;
  text: string;
  due: string | null;
  due_date: string | null;
  from_user_id: string | null;
  from_name: string | null;
  status: "pending" | "approved" | "dropped";
  done: boolean;
  created_at: string;
}

/** What RLS shows this user: approved tasks for them, and pending ones they may approve. */
export async function listHandoffs(db: Db, orgIds: string[]): Promise<HandoffRow[]> {
  if (!orgIds.length) return [];
  const { data, error } = await db
    .from("task_handoffs")
    .select("id, org_id, meeting_id, item_id, owner_person_id, text, due, due_date, from_user_id, from_name, status, done, created_at")
    .in("org_id", orgIds)
    .in("status", ["pending", "approved"]);
  if (error) fail("handoffs", error);
  return (data ?? []) as HandoffRow[];
}

export async function approveHandoff(db: Db, id: string, text: string): Promise<boolean> {
  const { data, error } = await db.rpc("approve_task_handoff", { p_id: id, p_text: text });
  if (error) fail("approve", error);
  return data === true;
}

export async function dropHandoff(db: Db, id: string): Promise<boolean> {
  const { data, error } = await db.rpc("drop_task_handoff", { p_id: id });
  if (error) fail("drop", error);
  return data === true;
}

export async function setHandoffDone(db: Db, id: string, done: boolean): Promise<boolean> {
  const { data, error } = await db.rpc("set_task_handoff_done", { p_id: id, p_done: done });
  if (error) fail("done", error);
  return data === true;
}

export interface CustomerRow {
  id: string;
  name: string;
  domain: string;
}

export async function listCustomers(db: Db, orgId: string): Promise<CustomerRow[]> {
  const { data, error } = await db.from("contexts").select("id, name, domain").eq("org_id", orgId).not("domain", "is", null).order("name");
  if (error) fail("customers", error);
  return (data ?? []) as CustomerRow[];
}

/** The customer for a domain, created on first sight (service role). */
export async function customerForDomain(orgId: string, domain: string, name: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin().rpc("customer_for_domain", { p_org_id: orgId, p_domain: domain, p_name: name });
  if (error) fail("customer", error);
  return (data as string | null) ?? null;
}

/** The companies the signed-in user is a member of (RLS), oldest first. */
export async function listMyForetag(db: Db): Promise<{ id: string; name: string; role: "admin" | "member"; logo_updated_at: string | null; logo_aspect: number | null }[]> {
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return [];
  const { data, error } = await db.from("orgs").select("id, name, kind, logo_updated_at, logo_aspect, org_members!inner(role)").eq("org_members.user_id", user.id).eq("kind", "foretag").order("created_at");
  if (error) fail("my companies", error);
  return ((data ?? []) as unknown as { id: string; name: string; logo_updated_at: string | null; logo_aspect: number | null; org_members: { role: "admin" | "member" }[] }[]).map((o) => ({
    id: o.id,
    name: o.name,
    role: o.org_members[0].role,
    logo_updated_at: o.logo_updated_at ?? null,
    logo_aspect: o.logo_aspect ?? null,
  }));
}

/** The ids of the companies `userId` is a member of (RLS), for the top rail (app/(app)/layout.tsx). */
export async function myForetagIds(db: Db, userId: string): Promise<string[]> {
  const { data, error } = await db.from("orgs").select("id, org_members!inner(user_id)").eq("org_members.user_id", userId).eq("kind", "foretag");
  if (error) fail("my company ids", error);
  return (data ?? []).map((o) => o.id as string);
}
