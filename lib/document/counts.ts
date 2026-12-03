import type { DocLine, MeetingDocument } from "./model";

// Client-safe (type-only import): the meeting page renders in the /design gallery too.

/**
 * The recap's numbers, from the document itself (so "I korthet" never disagrees with it): each
 * decision and this meeting's tasks once (a tasks-section copy is the same task; a carried task
 * from last time is not this meeting's), and how many of those are ticked.
 */
export function documentCounts(doc: MeetingDocument): { decisions: number; tasks: number; done: number } {
  const own = [...doc.groups.flatMap((g) => g.lines), ...(doc.tasks?.lines ?? [])].filter((l) => !l.copyOf);
  const tasks = own.filter((l) => l.kind === "task" && !l.carried);
  return { decisions: own.filter((l) => l.kind === "decision").length, tasks: tasks.length, done: tasks.filter((l) => l.done).length };
}

/**
 * A task and its copy in "Vad ska vi göra till nästa gång?" are one task: the key the page keeps a
 * pending change under, so ticking or editing either shows on both at once (the server changes both).
 */
export function lineFamily(line: Pick<DocLine, "id" | "copyOf">): string {
  return line.copyOf ?? line.id;
}
