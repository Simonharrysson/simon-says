import type { NoteSection } from "@/lib/db/types";

// The v1 notes tab's section headings, apart from create.ts (which pulls in the Google clients),
// so the start card's preview (lib/meetings/start-preview.ts) can read the very same list in the
// browser. create.ts writes these; the preview shows these: one source.

/** Section headings of the notes tab, in order. */
export const SECTIONS: { section: NoteSection; title: string }[] = [
  { section: "attendees", title: "Närvarande" },
  { section: "decision", title: "Beslut" },
  { section: "action", title: "Att göra" },
  { section: "note", title: "Diskuterat" },
  { section: "now", title: "Pågår nu" },
];

/**
 * A topic Doc's fixed heading (Standard, lib/notes/topics.ts): only "Att göra", stored under the key
 * `tasks`; the topic headings are written as the meeting reaches them (lib/docs/topic-render.ts).
 */
export const TOPIC_TASKS_TITLE = "Att göra";
