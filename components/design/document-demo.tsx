import type { DocGroup, DocLine, MeetingDocument } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";

// The meeting's document (PR A) for the /design gallery: a fictional förening's weekly meeting,
// built as lib/document/model.ts would build it (no server, no Doc writer in the client bundle).

export const documentViews = [
  { id: "doc-live", title: "Dokumentet · live, fylls i medan ni pratar" },
  { id: "doc-live-editing", title: "Dokumentet · live, en rad ändras" },
  { id: "doc-live-empty", title: "Dokumentet · live, första minuten" },
  { id: "doc-finished", title: "Dokumentet · mötessidan efteråt" },
  { id: "doc-finished-editing", title: "Dokumentet · mötessidan, uppgift: vem och när" },
  { id: "doc-adding", title: "Dokumentet · lägg till en rad under en punkt" },
  { id: "doc-readonly", title: "Dokumentet · gäst, bara läsa" },
] as const;

const line = (over: Partial<DocLine> & Pick<DocLine, "id" | "kind" | "text">): DocLine => ({
  owner: null,
  ownerPersonId: null,
  due: null,
  dueDate: null,
  doneWhen: null,
  done: false,
  doneBy: null,
  carried: false,
  edited: false,
  docLine: over.text,
  copyOf: null,
  ...over,
});

const group = (key: string, label: string | null, lines: DocLine[]): DocGroup => ({ key, label, role: "topic", lines });

export const demoPeople = [
  { id: "00000000-0000-4000-8000-00000000000a", name: "Anna Berg" },
  { id: "00000000-0000-4000-8000-00000000000b", name: "Erik Lund" },
  { id: "00000000-0000-4000-8000-00000000000c", name: "Sara Nyström" },
];

export function demoDocument(startedAt: string, endedAt: string | null): MeetingDocument {
  return {
    title: "Veckomöte",
    startedAt,
    endedAt,
    attendees: ["Anna Berg, Erik Lund, Sara Nyström"],
    empty: false,
    groups: [
      group("ag-1", "Godkänn dagordning", [line({ id: "n1", kind: "decision", text: "Dagordningen godkändes." })]),
      group("ag-3", "Från förra veckan", [
        line({ id: "c1", kind: "task", text: "Skicka inbjudan till medlemmarna", owner: "Sara Nyström", due: "fredag", done: true, doneBy: "Anna Berg", carried: true }),
        line({ id: "c2", kind: "task", text: "Fråga kåren om bidrag", owner: "Erik Lund", due: "28 nov", carried: true }),
      ]),
      group("ag-4", "Hackathon i mars", [
        line({ id: "n2", kind: "fact", text: "38 anmälda, 30 platser." }),
        line({ id: "n3", kind: "fact", text: "Kårallen ledig 14 mars, 3 000 kr med städning.", edited: true }),
        line({ id: "n4", kind: "decision", text: "Hackathonet hålls 14 mars i Kårallen." }),
        line({ id: "n5", kind: "decision", text: "Inträdet blir 50 kr." }),
        line({ id: "n6", kind: "task", text: "Boka Kårallen", owner: "Anna Berg", ownerPersonId: demoPeople[0].id, due: "fredag" }),
        line({ id: "n7", kind: "task", text: "Öppna en väntelista" }),
      ]),
      group("ag-5", "Ekonomi", [line({ id: "n8", kind: "fact", text: "Kassan: 12 400 kr." })]),
      group("ag-6", "Övrigt", []),
    ],
    tasks: {
      key: "tasks",
      label: "Vad ska vi göra till nästa gång?",
      role: null,
      lines: [
        line({ id: "n6-t", kind: "task", text: "Boka Kårallen", owner: "Anna Berg", ownerPersonId: demoPeople[0].id, due: "fredag", copyOf: "n6" }),
        line({ id: "n7-t", kind: "task", text: "Öppna en väntelista", copyOf: "n7" }),
      ],
    },
  };
}

export function emptyDemoDocument(startedAt: string): MeetingDocument {
  const d = demoDocument(startedAt, null);
  return { ...d, attendees: [], empty: true, groups: d.groups.map((g) => ({ ...g, lines: [] })), tasks: d.tasks && { ...d.tasks, lines: [] } };
}

/** Edits stay in the page: a short wait, then fine (the component shows its own change). */
export const demoEdit = async (_op: LineOp): Promise<EditResult> => {
  await new Promise((r) => setTimeout(r, 250));
  return { ok: true };
};
