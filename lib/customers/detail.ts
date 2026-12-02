import type { SubjectDetail } from "@/lib/history/briefs-input";

// The customer detail's meetings (0086). Pure, shared by the server page and the client detail.

export interface DetailMeeting {
  id: string;
  date: string;
  source: "import" | "simonsays";
  label: string | null;
  /** A Simon Says meeting still running: ▶ opens the live page. */
  live?: boolean;
  decisions: string[];
  tasks: { text: string; owner: string | null; done: boolean | null }[];
}

/** The brief's meetings and the customer's own (calendar) meetings, newest first, once each. */
export function detailMeetings(detail: SubjectDetail | null, own: DetailMeeting[] = []): DetailMeeting[] {
  const by = new Map<string, DetailMeeting>();
  for (const m of detail?.meetings ?? []) by.set(m.id, m);
  for (const m of own) by.set(m.id, { ...m, decisions: by.get(m.id)?.decisions ?? m.decisions, tasks: by.get(m.id)?.tasks ?? m.tasks });
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date));
}

