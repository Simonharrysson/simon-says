/**
 * Convert AMI meetings (manual word transcripts) into the bench's fixture format, with coarse gold.
 *
 *   npm run bench-ami -- [--ann ~/simon-says-data/ami/ann] [--out ~/simon-says-data/bench/ami] [--meetings ES2004a,ES2004b,ES2004c,ES2004d]
 *
 * Writes <out>/<meeting>.jsonl (one line per AMI segment, speakers A–D), <meeting>.expected.json
 * (speaker names = AMI role names) and <meeting>.gold.json (status "coarse"). The corpus data
 * stays outside the repo; the licence and attribution are in docs/bench-attribution.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentLines, amiExpected, amiGold, meetingRoles } from "./lib/bench-ami";
import { mmss } from "./lib/notes-run";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const ann = arg("ann") ?? join(homedir(), "simon-says-data", "ami", "ann");
const out = arg("out") ?? join(homedir(), "simon-says-data", "bench", "ami");
const meetings = (arg("meetings") ?? "ES2004a,ES2004b,ES2004c,ES2004d").split(",");

mkdirSync(out, { recursive: true });
const meetingsXml = readFileSync(join(ann, "corpusResources", "meetings.xml"), "latin1");
for (const m of meetings) {
  const roles = meetingRoles(meetingsXml, m);
  const lines = Object.keys(roles)
    .filter((agent) => existsSync(join(ann, "words", `${m}.${agent}.words.xml`)))
    .flatMap((agent) =>
      agentLines(agent, readFileSync(join(ann, "words", `${m}.${agent}.words.xml`), "latin1"), readFileSync(join(ann, "segments", `${m}.${agent}.segments.xml`), "latin1")),
    )
    .sort((a, b) => a.startMs - b.startMs || a.speaker.localeCompare(b.speaker));
  writeFileSync(join(out, `${m}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  writeFileSync(join(out, `${m}.expected.json`), JSON.stringify(amiExpected(m, roles), null, 2) + "\n");
  const gold = amiGold(m, readFileSync(join(ann, "abstractive", `${m}.abssumm.xml`), "latin1"));
  writeFileSync(join(out, `${m}.gold.json`), JSON.stringify(gold, null, 2) + "\n");
  const count = (c: string) => gold.items.filter((i) => i.category === c).length;
  console.log(
    `${m}: ${lines.length} lines, ${mmss(lines.at(-1)!.startMs + 5000)}, roles ${Object.entries(roles).map(([a, r]) => `${a}=${r}`).join(" ")}; ` +
      `gold ${count("my_commitment") + count("other_commitment")} commitments, ${count("decision")} decisions, ${count("open_question")} open questions`,
  );
}
console.log(`→ ${out}`);
