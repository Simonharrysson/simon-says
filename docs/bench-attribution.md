# Bench data: attribution

`npm run bench -- --source ami` (scripts/bench.ts) uses meetings from the **AMI Meeting Corpus**.
The corpus is not in this repo. `npm run bench-ami` (scripts/bench-ami.ts) converts a local
copy of the manual annotations (`ami_public_manual_1.6.2`) into transcript fixtures and coarse gold
labels under `~/simon-says-data/bench/ami/`, outside the repo.

- **Source:** AMI Meeting Corpus, University of Edinburgh and the AMI Consortium,
  https://groups.inf.ed.ac.uk/ami/corpus/
- **Licence:** Creative Commons Attribution 4.0 International (CC BY 4.0),
  https://creativecommons.org/licenses/by/4.0/
- **Citation:** Carletta, J. et al. (2005). *The AMI Meeting Corpus: A Pre-Announcement.*
  Machine Learning for Multimodal Interaction (MLMI 2005), LNCS 3869, Springer.
- **What we use:** the manual word transcripts (`words/`), their segments (`segments/`), the
  speaker roles (`corpusResources/meetings.xml`) and the abstractive summaries
  (`abstractive/*.abssumm.xml`: actions, decisions, problems) of the ES2004 series.
- **What we change:** we join words into one transcript line per segment, label speakers A–D with
  their scenario roles, and map summary sentences to bench categories (actions → commitments,
  decisions → decision, problems → open question). These derived labels are ours, not the
  corpus authors'.

The private source (`npm run bench-private`) reads the user's own meetings into
`~/simon-says-private/bench/`. Nothing from those meetings may enter the repo, fixtures, commit
messages, PR text or committed prompts. The bench fixtures in `fixtures/notes/bench-*` are invented.
