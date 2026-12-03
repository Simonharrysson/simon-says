import { isAgentTask } from "@/lib/agent/tasks";
import type { NoteItemRow } from "@/lib/db/types";
import { isMine, myPersonIds, type HomePerson } from "@/lib/home/tasks";
import { canRunMeeting, type OrgRole } from "@/lib/meetings/access";

// Who may change a meeting's protocol in the app (PR A). Pure; the server decides with these, the
// page only hides what the server would refuse.

/**
 * May this person edit the protocol's lines? A member of the org (admin or member: the rule for
 * the Doc, which every member may write), never a guest. In Privat only the meeting's own owner.
 */
export function canEditDocument(input: { role: OrgRole | string | null; orgKind: string | null | undefined; isStarter: boolean }): boolean {
  if (input.orgKind === "privat") return input.isStarter;
  return canRunMeeting(input.role === "admin" || input.role === "member" ? input.role : null);
}

/**
 * May this person tick (or untick) a task? THE rule, in one place: the protocol, the meeting
 * page and Mina uppgifter (lib/home/complete.ts, lib/home/meeting.ts) all ask this, so they agree.
 * Decided by the owner (2026-12-03): anyone who may edit the protocol, during and after the
 * meeting; who ticked is kept (done_by) and shown. The other inputs stay for a narrower rule.
 */
export function mayTickTask(input: { mayEdit: boolean; live: boolean; privat?: boolean; mine: boolean; assigner: boolean; isAdmin: boolean }): boolean {
  return input.mayEdit;
}

/** `mayTickTask` for one task row (`row`: the task itself, not its tasks-section copy). */
export function mayTickRow(
  row: Pick<NoteItemRow, "owner" | "owner_person_id" | "locked">,
  ctx: { mayEdit: boolean; live: boolean; privat: boolean; isAdmin: boolean; isStarter: boolean; userId: string; orgId: string; people: HomePerson[] },
): boolean {
  return mayTickTask({
    mayEdit: ctx.mayEdit,
    live: ctx.live,
    privat: ctx.privat,
    isAdmin: ctx.isAdmin,
    mine: isMine(row, ctx.people, myPersonIds(ctx.people, ctx.orgId, ctx.userId)),
    assigner: ctx.isStarter && isAgentTask(row, ctx.people),
  });
}

/**
 * May this person share the protocol as a read-only link (0092: create, copy, revoke)? The same
 * person who may edit it: a member, never a guest; in Privat only the meeting's own owner. The
 * caller has already read the meeting as this person (RLS: they can see it at all), so a meeting
 * kept to a smaller audience is shared only by someone in it.
 */
export function canShareDocument(input: { role: OrgRole | string | null; orgKind: string | null | undefined; isStarter: boolean }): boolean {
  return canEditDocument(input);
}

/**
 * May this person make or copy the read-only link (0092)? Anyone who may share it, except on a
 * meeting kept to fewer people (private, or one group's): there only who started it or an org
 * admin, so a link never widens a smaller audience on someone else's say. Revoking stays with
 * anyone who may share (canShareDocument): stopping a link is always safe.
 */
export function mayCreateShareLink(input: { mayShare: boolean; restricted: boolean; isStarter: boolean; isAdmin: boolean }): boolean {
  if (!input.mayShare) return false;
  return !input.restricted || input.isStarter || input.isAdmin;
}
