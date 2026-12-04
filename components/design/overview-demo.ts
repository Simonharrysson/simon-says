import type { Overview } from "@/lib/dashboard/overview";
import type { OverviewGoal } from "@/components/views/OverviewView";
import type { OrgGoalSuggestion } from "@/lib/dashboard/load";

// Fictional data for the /design Översikt states (goals, suggestions and the basis line). No real förening, people or content.

export const OVERVIEW_NOW = new Date("2026-11-24T18:42:00Z");

export const demoOverview: Overview = {
  meetingCount: 11,
  firstMeeting: "2026-09-08T17:00:00Z",
  imported: { count: 0, first: null, last: null },
};

export const demoGoals: OverviewGoal[] = [
  { id: "00000000-0000-4000-8000-0000000000a1", title: "Fler medlemmar till våren", why: "Minst 60 medlemmar till mars." },
  { id: "00000000-0000-4000-8000-0000000000a2", title: "En spelturnering i vår", why: null, fromMeetingId: "00000000-0000-4000-8000-0000000000b1" },
  { id: "00000000-0000-4000-8000-0000000000a3", title: "Ny bank för föreningen", why: null, doneAt: "2026-11-10T18:00:00Z" },
];

/** A goal someone named in a meeting (0095): "Förslag: … · Lägg till · Inte nu". */
export const demoSuggestions: OrgGoalSuggestion[] = [
  { id: "00000000-0000-4000-8000-0000000000c1", title: "Fasta spelkvällar varje vecka", meetingId: "00000000-0000-4000-8000-0000000000b2", meetingAt: "2026-11-18T17:00:00Z", quote: "Vårt mål är fasta spelkvällar varje vecka, det är det viktigaste." },
];

export const emptyOverview: Overview = {
  meetingCount: 0,
  firstMeeting: null,
  imported: { count: 0, first: null, last: null },
};

/** Own meetings plus 48 imported protocols. */
export const demoOverviewWithHistory: Overview = {
  ...demoOverview,
  imported: { count: 48, first: "2024-10-08", last: "2026-06-09" },
};

/** Only imported protocols, no meeting with Simon Says yet. */
export const demoOverviewHistoryOnly: Overview = {
  ...emptyOverview,
  imported: { count: 48, first: "2024-10-08", last: "2026-06-09" },
};
