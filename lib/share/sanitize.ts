import type { DocGroup, DocLine, MeetingDocument } from "@/lib/document/model";

// What the public page (/p/<token>) hands its client component, which React serializes into the
// HTML: the protocol's words only. Line ids are the stored note ids, owners carry a person id and
// "✓ av" a member's name: all replaced or dropped here, so no org, member, person or meeting id
// reaches a stranger. Pure, so a test can pin it.

export function publicDocument(doc: MeetingDocument): MeetingDocument {
  const ids = new Map<string, string>();
  const idOf = (id: string) => {
    let out = ids.get(id);
    if (!out) ids.set(id, (out = `l${ids.size + 1}`));
    return out;
  };
  // The tasks section's copies point at their task: number the originals first.
  for (const g of doc.groups) for (const l of g.lines) idOf(l.id);
  const line = (l: DocLine): DocLine => ({
    id: idOf(l.id),
    kind: l.kind,
    text: l.text,
    owner: l.owner,
    ownerPersonId: null,
    due: l.due,
    dueDate: l.dueDate,
    doneWhen: l.doneWhen,
    done: l.done,
    doneBy: null,
    carried: l.carried,
    edited: false,
    docLine: l.docLine,
    copyOf: l.copyOf ? idOf(l.copyOf) : null,
  });
  const group = (g: DocGroup): DocGroup => ({ key: g.key, label: g.label, role: g.role, lines: g.lines.map(line) });
  return {
    title: doc.title,
    startedAt: doc.startedAt,
    endedAt: doc.endedAt,
    attendees: [...doc.attendees],
    groups: doc.groups.map(group),
    tasks: doc.tasks ? group(doc.tasks) : null,
    empty: doc.empty,
  };
}
