// Goal suggestions (spec 2026-12-02 §7, PR F, migration 0095): Simon Says never makes goals; it
// only suggests one after a meeting where someone explicitly called something a goal. The summary
// call (ai.ts) returns what it heard as { title, said }; this guard keeps a suggestion only when
//   - `said` really is in the transcript, word for word;
//   - `said` reads as a goal statement ("vårt mål är …", "målet är …", "ett mål", "our goal is …"),
//     never "målgrupp" / "mål-grupp" or sports ("gjorde mål");
//   - the title is grounded in `said`: most of its content words were said (an injected or
//     invented title is dropped).
// The model alone is not trusted with "explicit". Pure.

/** At most this many suggestions per meeting (add_goal_suggestions refuses more). */
export const MAX_GOAL_SUGGESTIONS_PER_MEETING = 3;
/** The quote kept with a suggestion (shown under it; 0095 allows 300). */
const MAX_QUOTE = 300;
/** Share of the title's content words that must be in the quote. */
const GROUNDED_SHARE = 0.6;

// The goal word itself, as a whole word: never followed by a letter, "-" or "_" + letter
// (målgrupp, mål-grupp, mål_grupp), never preceded by a letter (måla, tidsmål is not listed).
const WORD =
  "(?:mål|målet|målen|målsättning|målsättningen|målsättningar|målsättningarna|delmål|delmålet|delmålen|huvudmål|huvudmålet|årsmål|årsmålet|årsmålen|goal|goals)";
const GOAL_WORD = new RegExp(`(?<![\\p{L}_-])${WORD}(?![-_]?\\p{L})`, "iu");
// Sports: "gjorde mål", "göra ett mål", "släppte in två mål" …
const SPORTS = /(?<!\p{L})(?:gjorde|göra|gör|gjort|görs|gjordes|sköt|skjuta|skjuter|släppte|släppa|släpper|vann|förlorade)(?:\s+in)?(?:\s+(?:ett|två|tre|fyra|fem|\d+|många|fler|flera))?\s+mål(?![-_]?\p{L})/iu;
// A goal statement: the goal word with a statement around it.
const STATEMENT = new RegExp(
  [
    // "vårt mål", "ett mål", "som mål", "huvudmålet", "målet är", "målsättningen blir" …
    `(?<!\\p{L})(?:vårt|våra|vår|ert|era|mitt|mina|deras|ett|nytt|nya|som|till|årets|terminens|föreningens|styrelsens)\\s+${WORD}(?![-_]?\\p{L})`,
    `(?<![\\p{L}_-])${WORD}\\s+(?:är|blir|ska|bör|för|med|till|om|i|på|nu)(?!\\p{L})`,
    `(?<![\\p{L}_-])(?:huvudmål|huvudmålet|årsmål|årsmålet|årsmålen|målsättning|målsättningen|målsättningar|målsättningarna|delmål|delmålet|delmålen)(?![-_]?\\p{L})`,
    // English: "our goal", "a goal", "the goal is", "goals for"
    `(?<!\\p{L})(?:our|my|their|a|the|main|new)\\s+goals?(?!\\p{L})`,
    `(?<!\\p{L})goals?\\s+(?:is|are|for|this|next|to)(?!\\p{L})`,
  ].join("|"),
  "iu",
);

/** Lower case, letters and digits only, single spaces: for matching a quote with the transcript. */
const norm = (s: string) =>
  s
    .normalize("NFC")
    .toLocaleLowerCase("sv")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The line reads as a goal statement (the goal word, said as a goal; not målgrupp, not sports). */
export function saysGoal(s: string): boolean {
  const t = s.normalize("NFC");
  return GOAL_WORD.test(t) && !SPORTS.test(t) && STATEMENT.test(t);
}

// Words that say nothing about which goal it is (as lib/prepare/goals.ts).
const STOP = new Set(
  "att och för med till från under inom utan över efter innan mellan genom eller samt även också inte mer mera fler flera bättre bra nya nytt alla allt egen eget egna våra vårt vår deras ska skall kunna göra blir vara varje mycket stor större stora hela året årets terminen kommande the and for with our that this have more".split(
    " ",
  ),
);
const stem = (w: string) => w.slice(0, 5);
const contentStems = (s: string) => [...new Set(norm(s).split(" ").filter((w) => w.length >= 4 && !STOP.has(w) && !GOAL_WORD.test(w)).map(stem))];

/** Most of the title's content words were said in `quote` (5-letter stems). A title with none: not grounded. */
export function grounded(title: string, quote: string): boolean {
  const want = contentStems(title);
  if (!want.length) return false;
  const have = new Set(norm(quote).split(" ").filter((w) => w.length >= 4).map(stem));
  return want.filter((w) => have.has(w)).length >= Math.ceil(want.length * GROUNDED_SHARE);
}

/**
 * The suggestions to store: each candidate whose `said` is a goal statement, is found word for
 * word in one transcript line (`lines`: "[HH:MM:SS] speaker: text" or plain text), and grounds its
 * title. Deduped on the title (case and spaces ignored), at most MAX_GOAL_SUGGESTIONS_PER_MEETING.
 * `quote`: `said` trimmed, for the admin to see what was said.
 */
export function explicitGoals(candidates: { title: string; said: string }[], lines: string[]): { title: string; quote: string }[] {
  const said = lines.map(norm).filter(Boolean);
  const out: { title: string; quote: string }[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const title = c.title.replace(/\s+/g, " ").trim();
    const quote = norm(c.said);
    // A few words at least: "mål" alone proves nothing about which goal.
    if (!title || quote.split(" ").length < 3 || !saysGoal(c.said)) continue;
    if (!said.some((l) => l.includes(quote))) continue;
    if (!grounded(title, c.said)) continue;
    const key = title.toLocaleLowerCase("sv");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: Array.from(title).slice(0, 80).join(""), quote: Array.from(c.said.replace(/\s+/g, " ").trim()).slice(0, MAX_QUOTE).join("") });
    if (out.length >= MAX_GOAL_SUGGESTIONS_PER_MEETING) break;
  }
  return out;
}
