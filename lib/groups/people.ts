// The people tree (0062): who reports to whom, read from the groups underneath. A person sits in a
// group; that group's head (head_person_id) is their manager; the top group (no head) means no
// manager; no place (group_id null, or an archived group) means outside the tree. Pure.
//
// A box (0075, "Leder tillsammans"): a team with several heads (groups.head_ids). They sit at the
// same level and share the team: the people in it report to the box, shown as its first head's
// card (head_person_id) with every head's face on it.

import type { GroupRow } from "@/lib/foretag/tree";

export interface PersonRow {
  id: string;
  name: string;
  role?: string | null;
  email?: string | null;
  member_user_id: string | null;
  group_id: string | null;
  canvas_x?: number | null;
  canvas_y?: number | null;
  /** 0051: the member linked themself ("Vem av dessa är du?"); turning the tree on leaves them for an admin to place. */
  self_linked_at?: string | null;
}

export interface Member {
  userId: string;
  email: string;
  role: "admin" | "member";
}

export interface TreePersonView {
  /** `p:<person id>` for a person row, `u:<user id>` for a member account without one. */
  key: string;
  personId: string | null;
  userId: string | null;
  name: string;
  role: string | null;
  email: string | null;
  admin: boolean;
  you: boolean;
  /** In the tree (has a place). */
  placed: boolean;
  /** Who they report to (a person id), or null: at the top, or outside the tree. A box's people report to its first head. */
  managerId: string | null;
  /** 0075: the box they co-lead (its first head's person id, theirs included), or null when they lead alone or not at all. */
  box: string | null;
  /** 0075: their place in the box (oldest head first), for the order of faces and names. */
  boxRank?: number;
  canvas_x: number | null;
  canvas_y: number | null;
}

export function peopleTree(people: PersonRow[], groups: GroupRow[], members: Member[], userId: string): TreePersonView[] {
  const active = new Map(groups.filter((g) => !g.archived_at).map((g) => [g.id, g]));
  const byUser = new Map(members.map((m) => [m.userId, m]));
  const placedIds = new Set(people.filter((p) => p.group_id && active.has(p.group_id)).map((p) => p.id));
  const linked = new Set(people.flatMap((p) => (p.member_user_id ? [p.member_user_id] : [])));
  // Each team's lead (its first head, or the first placed one) and the boxes (two or more placed heads).
  const lead = new Map<string, string>();
  const boxOf = new Map<string, string>();
  const rankOf = new Map<string, number>();
  for (const g of active.values()) {
    const ids = (g.head_ids?.length ? g.head_ids : g.head_person_id ? [g.head_person_id] : []).filter((id) => placedIds.has(id));
    const first = g.head_person_id && ids.includes(g.head_person_id) ? g.head_person_id : ids[0];
    if (!first) continue;
    lead.set(g.id, first);
    if (ids.length >= 2)
      [first, ...ids.filter((id) => id !== first)].forEach((id, i) => {
        boxOf.set(id, first);
        rankOf.set(id, i);
      });
  }
  const rows: TreePersonView[] = people.map((p) => {
    const m = p.member_user_id ? byUser.get(p.member_user_id) : undefined;
    const group = p.group_id ? active.get(p.group_id) : undefined;
    const head = group ? (lead.get(group.id) ?? group.head_person_id ?? null) : null;
    return {
      key: `p:${p.id}`,
      personId: p.id,
      userId: p.member_user_id,
      name: p.name,
      role: p.role ?? null,
      email: p.email ?? m?.email ?? null,
      admin: m?.role === "admin",
      you: p.member_user_id !== null && p.member_user_id === userId,
      placed: Boolean(group),
      managerId: head && head !== p.id && placedIds.has(head) ? head : null,
      box: boxOf.get(p.id) ?? null,
      ...(rankOf.has(p.id) ? { boxRank: rankOf.get(p.id) } : {}),
      canvas_x: p.canvas_x ?? null,
      canvas_y: p.canvas_y ?? null,
    };
  });
  // A manager chain that loops (only possible in hand-edited data): cut it at the top.
  const byId = new Map(rows.map((r) => [r.personId!, r]));
  for (const r of rows) {
    const seen = new Set<string>([r.personId!]);
    let walk = r.managerId;
    while (walk) {
      if (seen.has(walk)) {
        r.managerId = null;
        break;
      }
      seen.add(walk);
      walk = byId.get(walk)?.managerId ?? null;
    }
  }
  const accounts: TreePersonView[] = members
    .filter((m) => !linked.has(m.userId))
    .map((m) => ({
      key: `u:${m.userId}`,
      personId: null,
      userId: m.userId,
      name: m.email,
      role: null,
      email: m.email,
      admin: m.role === "admin",
      you: m.userId === userId,
      placed: false,
      managerId: null,
      box: null,
      canvas_x: null,
      canvas_y: null,
    }));
  return [...rows.sort((a, b) => a.name.localeCompare(b.name, "sv")), ...accounts];
}

/** A box's heads, its first head first (0075). Empty when `boxId` is no box. */
export function boxMembers(people: TreePersonView[], boxId: string | null): TreePersonView[] {
  if (!boxId) return [];
  const members = people.filter((p) => p.box === boxId && p.personId).sort((a, b) => (a.boxRank ?? 0) - (b.boxRank ?? 0));
  return [...members.filter((p) => p.personId === boxId), ...members.filter((p) => p.personId !== boxId)];
}

/** "Simon · Martin · Daniel": the names on a box's card (a person alone: their name). */
export function boxName(people: TreePersonView[], person: TreePersonView): string {
  const members = boxMembers(people, person.box);
  return members.length >= 2 ? members.map((p) => p.name).join(" · ") : person.name;
}

/**
 * `id` stops co-leading (optimistic "Lämna", or before joining another box): the others keep the
 * box; when its first head leaves, the next one takes over the team's people. Pure.
 */
export function leaveBox(people: TreePersonView[], id: string): TreePersonView[] {
  const me = people.find((p) => p.personId === id);
  if (!me?.box) return people;
  const rest = boxMembers(people, me.box).filter((p) => p.personId !== id);
  const lead = me.box === id ? (rest[0]?.personId ?? null) : me.box;
  const box = rest.length >= 2 ? lead : null;
  return people.map((p) => {
    if (p.personId === id) return { ...p, box: null };
    if (p.box === me.box) return { ...p, box };
    if (me.box === id && p.managerId === id && p.placed && lead) return { ...p, managerId: lead };
    return p;
  });
}

/** `id` co-leads with `withId` (optimistic "Leder tillsammans med"): one box, at `withId`'s level. Pure. */
export function joinBox(people: TreePersonView[], id: string, withId: string): TreePersonView[] {
  const left = leaveBox(people, id);
  const a = left.find((p) => p.personId === withId);
  if (!a || id === withId) return people;
  const box = a.box ?? withId;
  const last = Math.max(0, ...left.filter((p) => p.box === box).map((p) => p.boxRank ?? 0));
  return left.map((p) =>
    p.personId === id ? { ...p, placed: true, managerId: a.managerId, box, boxRank: last + 1 } : p.personId === withId && !a.box ? { ...p, box, boxRank: 0 } : p,
  );
}

/**
 * The placed people as tree rows (id = person id, parent = manager), so the tree helpers
 * (treeRows, connectCheck, layoutTree, canvasPositions) work on people exactly as on groups. A box
 * (0075) is one row: its first head's, named after every head.
 */
export function asTreeRows(people: TreePersonView[]): GroupRow[] {
  const placed = people.filter((p) => p.placed && p.personId && (!p.box || p.box === p.personId));
  const byId = new Map(placed.map((p) => [p.personId!, p]));
  const depth = (p: TreePersonView): number => {
    let d = 0;
    let walk = p.managerId;
    while (walk && byId.has(walk) && d < 100) {
      d++;
      walk = byId.get(walk)!.managerId;
    }
    return d;
  };
  return placed.map((p) => ({
    id: p.personId!,
    name: boxName(people, p),
    parent_group_id: p.managerId,
    depth: depth(p),
    position: 0,
    canvas_x: p.canvas_x,
    canvas_y: p.canvas_y,
  }));
}
