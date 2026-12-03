// "Från förra veckan": which earlier meetings may carry open tasks into a new one. One rule for the
// meeting start (lib/meetings/start.ts prefill) and Förbered möte's preview (lib/prep/store.ts
// carriedPreview, 0096), so the editor never shows tasks the meeting won't carry. Pure.

/** Which earlier meetings count: the same group (or the whole org's) and the same customer, or none at all. */
export type CarryScope = { groupId?: string | null; customerId?: string | null } | null;

/**
 * The tree (Företag 0050, a förening with groups 0054): the same group's earlier meetings (null:
 * the whole org's), never into or out of a Privat möte ("none"); a Företag also the same customer
 * only (or none). No tree: every meeting, a Företag still per customer.
 */
export function carryScope(o: { tree: boolean; company: boolean; groupId: string | null; private: boolean; customerId: string | null }): CarryScope | "none" {
  if (o.tree) return o.private ? "none" : { groupId: o.groupId, ...(o.company ? { customerId: o.customerId } : {}) };
  return o.company ? { customerId: o.customerId } : null;
}

/** Imported protocols are the whole org's: they carry only into a meeting for the whole org, never a customer's. */
export function carriesImports(scope: CarryScope | "none"): boolean {
  return scope !== "none" && (!scope || (!scope.groupId && !scope.customerId));
}
