import { isAgentTask } from "@/lib/agent/tasks";
import type { NoteItemRow } from "@/lib/db/types";
import { canTick, isMine, myPersonIds, type HomePerson } from "@/lib/home/tasks";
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
 * May this person tick (or untick) a task? THE rule, in one place (also Mina uppgifter's,
 * lib/home/complete.ts), so the protocol and Mina uppgifter always agree:
 * - while the meeting runs: anyone who may edit the protocol;
 * - after it: the task's owner, whoever gave it to Claude (the meeting's runner), or an admin.
 * Privat: its owner, always. ("Anyone who may edit" after the meeting too: return `mayEdit`.)
 */
export function mayTickTask(input: { mayEdit: boolean; live: boolean; privat?: boolean; mine: boolean; assigner: boolean; isAdmin: boolean }): boolean {
  if (!input.mayEdit) return false;
  if (input.live || input.privat) return true;
  return canTick({ mine: input.mine || input.assigner, isAdmin: input.isAdmin });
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
