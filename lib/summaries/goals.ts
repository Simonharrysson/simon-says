// Goal suggestions (spec 2026-12-02 §7, PR F, migration 0095): Simon Says never makes goals; it
// only suggests one after a meeting where someone explicitly called something a goal. The summary
// call (ai.ts) returns what it heard as { title, said }; this guard keeps a suggestion only when
// `said` really is in the transcript AND has the goal word in it. The model alone is not trusted
// with "explicit". Pure; `said` is only checked, never stored or shown.

/** At most this many suggestions per meeting (add_goal_suggestions refuses more). */
export const MAX_GOAL_SUGGESTIONS_PER_MEETING = 3;

// The word itself, as a whole word: "mål", "målet", "målen", "målsättning(en)", "delmål(et)",
// "goal(s)". Never "målgrupp", "måltid", "målvakt", "måla" (the letters around it must not be letters).
const GOAL_WORD = /(?<!\p{L})(?:mål|målet|målen|målsättning|målsättningen|målsättningar|delmål|delmålet|delmålen|goal|goals)(?!\p{L})/iu;

/** Lower case, letters and digits only, single spaces: for matching a quote with the transcript. */
const norm = (s: string) =>
  s
    .normalize("NFC")
    .toLocaleLowerCase("sv")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The line has the goal word in it. */
export const saysGoal = (s: string) => GOAL_WORD.test(s.normalize("NFC"));

/**
 * The titles to suggest: each candidate whose `said` has the goal word and is found, word for
 * word, in one transcript line (`lines`: "[HH:MM:SS] speaker: text" or plain text). Deduped on
 * the title (case and spaces ignored), at most MAX_GOAL_SUGGESTIONS_PER_MEETING.
 */
export function explicitGoals(candidates: { title: string; said: string }[], lines: string[]): string[] {
  const said = lines.map(norm).filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const title = c.title.replace(/\s+/g, " ").trim();
    const quote = norm(c.said);
    // A few words at least: "mål" alone proves nothing about which goal.
    if (!title || quote.split(" ").length < 3 || !saysGoal(c.said)) continue;
    if (!said.some((l) => l.includes(quote))) continue;
    const key = title.toLocaleLowerCase("sv");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(Array.from(title).slice(0, 80).join(""));
    if (out.length >= MAX_GOAL_SUGGESTIONS_PER_MEETING) break;
  }
  return out;
}
