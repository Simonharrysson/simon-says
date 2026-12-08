import { describe, expect, it } from "vitest";
import { followHeard, followMessage, heardText, initialFollow, makeScript, splitWords, tokens, type FollowState, type Heard, type Script } from "./follow";

// The real sentences of Konto → "Din röst" (lib/i18n/messages/sv/account.json) and transcripts
// shaped like ElevenLabs' realtime partials (measured 2026-12-06/08: one cumulative partial,
// revised as it goes, a commit without segment index at each pause after which the partial starts
// over, "sjutton" sometimes "17", "Says" heard as "sägs").
const S1 = "Simon Says lyssnar på mötet och skriver ner det viktigaste.";
const S2 = "Beslut hamnar hos rätt person, och sjutton möten senare finns allt kvar.";
const S3 = "Whether it's a call at nine thirty or a workshop, it keeps track.";
const S4 = "My voice is mine, and I can delete it whenever I like.";
const T1 = "Hej Simon Says, det är jag som pratar nu, i min vanliga röst och takt.";
const T2 = "Jag läser ett par meningar till, så att du hinner höra vem jag är.";
const T3 = "Känner du igen mig nu, när jag har läst allt det här högt?";

const script = makeScript([S1, S2, S3, S4]);

/** Feed partials in order; the state after the last. */
function feed(s: Script, texts: string[], from: FollowState = initialFollow()): FollowState {
  return texts.reduce((st, text) => followHeard(st, s, text), from);
}

const partial = (text: string) => JSON.stringify({ message_type: "partial_transcript", text });
const commit = (text: string) => JSON.stringify({ message_type: "committed_transcript", text });

/** Feed realtime messages as the page does (followMessage → followHeard); the sentence after each. */
function messages(s: Script, raws: string[]): number[] {
  let h: Heard = { committed: "", partial: "" };
  let st = initialFollow();
  return raws.map((raw) => {
    const next = followMessage(h, raw);
    if (next) {
      h = next;
      st = followHeard(st, s, heardText(h));
    }
    return st.sentence;
  });
}

describe("follow the reader (Konto → Din röst)", () => {
  it("normalises: case, punctuation, diacritics, numbers as digits", () => {
    expect(tokens("Simon Says lyssnar på mötet.")).toEqual(["simon", "says", "lyssnar", "pa", "motet"]);
    expect(tokens("och sjutton möten")).toEqual(["och", "17", "moten"]);
    expect(tokens("a call at 9:30")).toEqual(["a", "call", "at", "9", "30"]);
    expect(tokens("nine thirty")).toEqual(["9", "30"]);
    expect(tokens("it's – whenever")).toEqual(["its", "whenever"]);
    expect(tokens("Åsa Ärlig Öberg")).toEqual(["asa", "arlig", "oberg"]);
  });

  it("nothing heard: nothing moves", () => {
    expect(followHeard(initialFollow(), script, "")).toMatchObject({ sentence: 0, word: -1 });
    expect(followHeard(initialFollow(), script, "hm")).toMatchObject({ sentence: 0, word: -1 });
  });

  it("the start, as ElevenLabs hears it: a stray first partial counts for nothing, the first word at once", () => {
    // Measured 2026-12-07 (a synthetic voice played into the page): multilang's first partial on
    // half a word is often noise in another language ("嗯。", "Sí", "V"); the next one is the word.
    for (const stray of ["嗯。", "Sí", "Sí.", "V", "네."]) expect(followHeard(initialFollow(), script, stray).word).toBe(-1);
    const st = feed(script, ["Sí", "Simon"]);
    expect(st.word).toBe(0);
    // Never ahead: a half-heard word ("sä") is not yet "Says".
    expect(followHeard(st, script, "Simon sä").word).toBe(0);
    expect(feed(script, ["嗯。", "Simon", "Simon sä", "Simon sägs lyss"]).word).toBe(1);
  });

  it("the first words held while the transcript connects arrive at once: on the last of them, never past it", () => {
    const st = feed(script, ["Simon Says lyssnar på mötet och"]);
    expect(st).toMatchObject({ sentence: 0, word: 5 });
  });

  it("keeps the last word said, never one not said yet", () => {
    const st = feed(script, ["Simon", "Simon sägs lyssnar", "Simon sägs lyssnar på mö-"]);
    expect(st).toMatchObject({ sentence: 0, word: 3 });
  });

  it("a misheard word is skipped over, it goes on from the next one it knows", () => {
    expect(feed(script, ["Simon Says lyssnar på mötet och skrivare ner det"]).word).toBe(8);
  });

  it("a skipped word does not stop it", () => {
    expect(feed(script, ["Simon Says lyssnar mötet och skriver"]).word).toBe(6);
  });

  it("a repeated word or a restart never moves it back, and never far ahead", () => {
    let st = feed(script, ["Simon Says lyssnar på mötet"]);
    expect(st.word).toBe(4);
    st = followHeard(st, script, "Simon Says lyssnar på mötet Simon Says");
    expect(st.word).toBe(4);
    st = followHeard(st, script, "Simon Says lyssnar");
    expect(st.word).toBe(4);
  });

  it("a stray word far ahead in the sentence never jumps there", () => {
    // "det" is word 8; heard after "lyssnar" (word 2), it is too far ahead to count.
    expect(feed(script, ["Simon Says lyssnar det"]).word).toBe(2);
  });

  it("a sentence is done the moment its last word is heard, in its place", () => {
    const st = feed(script, ["Simon Says lyssnar på mötet och skriver ner det viktigaste."]);
    expect(st).toMatchObject({ sentence: 1, word: -1 });
  });

  it("the last two words heard end it, even with words missed on the way", () => {
    expect(feed(script, ["Simon sägs lyss och det viktigaste"]).sentence).toBe(1);
  });

  it("a pause mid-sentence never moves on, however long: most of it heard, but not its end", () => {
    // Nine of ten words heard; the reader breathes before "viktigaste". ElevenLabs sends the same
    // partial again and again while it is quiet, then commits at the pause.
    const raws = [partial("Simon Says lyssnar på mötet och skriver ner det"), ...Array(20).fill(partial("Simon Says lyssnar på mötet och skriver ner det")), commit("Simon Says lyssnar på mötet och skriver ner det.")];
    expect(messages(script, raws).every((s) => s === 0)).toBe(true);
    // The last word, after the pause (a new partial, after the commit): now it is done.
    expect(messages(script, [...raws, partial("Viktigaste.")]).at(-1)).toBe(1);
  });

  it("a breath at a comma never moves on", () => {
    const raws = [partial("Beslut hamnar hos rätt person,"), commit("Beslut hamnar hos rätt person."), partial("Och")];
    const s = makeScript([S2, S3]);
    expect(messages(s, raws)).toEqual([0, 0, 0]);
  });

  it("measured: a hesitation before the last words, with a commit in the middle (ElevenLabs, 2026-12-08)", () => {
    // The reader paused 1.4 s before "allt kvar": the commit ended on a half word ("finns-"), the
    // partial started over with a stray "Ja.", then the words. The old page lost everything before
    // the commit and moved on on the silence alone; here nothing moves until "kvar".
    const raws = [
      partial("Det viktigaste. Beslut hamnar hos rätt person och sjutton möten senare finns-"),
      partial("Det viktigaste. Beslut hamnar hos rätt person och sjutton möten senare finns."),
      partial("Det viktigaste. Beslut hamnar hos rätt person och sjutton möten senare finns..."),
      commit("Det viktigaste. Beslut hamnar hos rätt person och sjutton möten senare finns-"),
      partial("Ja."),
      partial("Allt"),
      partial("Allt kvar."),
      partial("Allt kvar. VTH"),
    ];
    const s = makeScript([S1, S2, S3]);
    // From "Simon Says lyssnar på mötet och skriver ner" (committed before, at the first pause).
    expect(messages(s, [commit("Simon sägs lyssnar på mötet och skriver ner."), ...raws])).toEqual([0, 1, 1, 1, 1, 1, 1, 2, 2]);
  });

  it("most of it heard but its last word misheard: the next sentence's first word takes over", () => {
    expect(feed(script, ["Simon Says lyssnar på mötet och skriver ner det vikingarna. Beslut"])).toMatchObject({ sentence: 1, word: 0 });
  });

  it("measured: a pause before the last words, then a short word misheard, never moves on (ElevenLabs, 2026-12-08)", () => {
    // "…or a workshop, it" [pause] "keeps track": the pause's commit, then "She is" for "keeps".
    // "is" is one of the next sentence's first words ("My voice is"): alone, it must not count.
    const s = makeScript([S3, S4]);
    const raws = [partial("Whether it's a call at nine thirty or a workshop, it"), commit("Whether it's a call at nine thirty or a workshop, it."), partial("She"), partial("She is"), partial("Käptstreck.")];
    expect(messages(s, raws)).toEqual([0, 0, 0, 0, 0]);
    expect(messages(s, [...raws, partial("Käptstreck. My voice")]).at(-1)).toBe(1);
  });

  it("most of a sentence heard, a short first word of the next alone never moves on; a long one does", () => {
    const most = "Simon Says lyssnar på mötet och skriver ner det";
    for (const short of ["My", "is", "a", "its"]) expect(feed(makeScript([S1, S4]), [`${most} ${short}`]).sentence, short).toBe(0);
    expect(feed(makeScript([S1, S4]), [`${most} voice`]).sentence).toBe(1);
  });

  it("heard poorly: a pause never moves on; the next sentence's words do", () => {
    // Real ElevenLabs on a synthetic voice (2026-12-06): the English sentence came back as
    // "Vet her it's a call at night heard the or workshop. It shapes".
    const s = makeScript([S3, S4]);
    const st = feed(s, ["Vet her it's a call at night heard the or workshop. It shapes"]);
    expect(st).toMatchObject({ sentence: 0 });
    expect(followHeard(st, s, "Vet her it's a call at night heard the or workshop. It shapes my voice")).toMatchObject({ sentence: 1, word: 1 });
  });

  it("stray words of the next sentence early on never count; three in a row (a reader who skipped ahead) do", () => {
    expect(feed(script, ["Simon Says beslut hamnar"])).toMatchObject({ sentence: 0, word: 1 });
    expect(feed(script, ["Simon Says beslut hamnar hos rätt"])).toMatchObject({ sentence: 1, word: 3 });
  });

  it("never ahead of the reader: no part of a sentence short of its last word ends it (all seven sentences)", () => {
    for (const texts of [[S1, S2, S3, S4], [T1, T2, T3]]) {
      const s = makeScript(texts);
      texts.forEach((text, i) => {
        const before = texts.slice(0, i).join(" ");
        const words = splitWords(text);
        let st = feed(s, before ? [before] : []);
        expect(st.sentence).toBe(i);
        for (let k = 1; k < words.length; k++) {
          st = followHeard(st, s, `${before} ${words.slice(0, k).join(" ")}`);
          expect(st.sentence, `"${words.slice(0, k).join(" ")}"`).toBe(i);
        }
        expect(followHeard(st, s, `${before} ${text}`).sentence).toBe(i + 1);
      });
    }
  });

  it("read straight on: the next sentence takes over, with its words", () => {
    expect(feed(script, ["Simon Says lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos"])).toMatchObject({ sentence: 1, word: 2 });
  });

  it("words of a finished sentence never count again in the next one", () => {
    let st = feed(script, ["Simon Says lyssnar på mötet och skriver ner det viktigaste."]);
    // The same partial again (no new words yet), then a revision of it.
    st = followHeard(st, script, "Simon Says lyssnar på mötet och skriver ner det viktigaste.");
    st = followHeard(st, script, "Simon sägs lyssnar på mötet och skriver ner det viktigaste");
    expect(st).toMatchObject({ sentence: 1, word: -1 });
    st = followHeard(st, script, "Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar");
    expect(st).toMatchObject({ sentence: 1, word: 1 });
  });

  it("a transcript that collapses and grows back never hands the last sentence's words to this one", () => {
    // Measured 2026-12-08: a partial dropped its last words ("…track. My voice is mine.") for a
    // moment, then had them again.
    let st = feed(script, [`${S1} ${S2} ${S3} My voice is mine.`]);
    expect(st).toMatchObject({ sentence: 3, word: 3 });
    st = followHeard(st, script, `${S1} ${S2} Whether it's a call at nine thirty or a workshop. It keeps`);
    expect(st).toMatchObject({ sentence: 3, word: 3 });
    st = followHeard(st, script, `${S1} ${S2} ${S3} My voice is mine and I`);
    expect(st).toMatchObject({ sentence: 3, word: 5 });
  });

  it("numbers: 'sjutton' heard as '17', 'nine thirty' as '9:30'", () => {
    let st = followHeard(initialFollow(), script, S1);
    st = followHeard(st, script, `${S1} Beslut hamnar hos rätt person och 17 möten`);
    expect(st).toMatchObject({ sentence: 1, word: 7 });
    st = followHeard(st, script, `${S1} Beslut hamnar hos rätt person och 17 möten senare finns allt kvar.`);
    expect(st.sentence).toBe(2);
    st = followHeard(st, script, `${S1} ${S2} Whether it's a call at 9:30 or`);
    expect(st).toMatchObject({ sentence: 2, word: 7 });
  });

  it("å, ä, ö heard without their marks still match, and the other way round", () => {
    expect(feed(makeScript([T2]), ["jag laser ett par meningar till sa att du hinner hora"]).word).toBe(10);
  });

  it("the test sentences: 'jag' twice is never taken for the later one too early", () => {
    const s = makeScript([T1, T2]);
    expect(feed(s, ["Hej Simon Says det är jag"])).toMatchObject({ sentence: 0, word: 5 });
  });

  it("the last sentence heard poorly (its last word misheard): never all read by silence; the page points to Klar instead", () => {
    // "like" heard as "look" (a close spelling like "lake" still counts), then the reader goes quiet:
    // no next sentence will come to take over.
    const heard = `${S1} ${S2} ${S3} My voice is mine and I can delete it whenever I look.`;
    const st = feed(script, [heard, heard, heard]);
    expect(st.sentence).toBe(3);
    // The hint (lib/voice/activity.ts pointToFinish) is what helps here; the mark stays honest.
    // A close mishearing is forgiven and ends it.
    expect(feed(script, [`${S1} ${S2} ${S3} My voice is mine and I can delete it whenever I lake.`]).sentence).toBe(4);
  });

  it("all sentences read: done, and it stays done", () => {
    const heard = [S1, S2, S3, S4].join(" ");
    const st = feed(script, [heard]);
    expect(st.sentence).toBe(4);
    expect(followHeard(st, script, `${heard} och lite till`).sentence).toBe(4);
  });

  it("the transcript measured from ElevenLabs on the real sentences gets through all four", () => {
    // Synthetic voice, 2026-12-06: the English half heard poorly, and still read to the end.
    const partials = [
      "Simon sägs lyssnar på mötet och skriver ner det viktigaste.",
      "Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person. Och sjutton",
      "Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person och 17 möten senare finns allt kvar.",
      'Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person och 17 möten senare finns allt kvar. "Vet her it\'s a call at night heard the or workshop. It shapes track.',
      'Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person och 17 möten senare finns allt kvar. "Vet her it\'s a call at night heard the or workshop. It shapes track. My voice is mine and I can delete it whenever I like."',
    ];
    expect(partials.map((p, i) => feed(script, partials.slice(0, i + 1)).sentence)).toEqual([1, 1, 2, 3, 4]);
  });

  it("knows how much of the sentence it has heard", () => {
    expect(feed(script, ["Simon Says lyssnar på mötet"]).matched).toBe(5);
    expect(script.sentences[0].count).toBe(10);
  });

  it("a revised transcript with fewer words before the boundary never loses the next sentence's words", () => {
    // ElevenLabs first hears "Simon sägs", later revises it to one word, "Simons".
    let st = feed(script, ["Simon sägs lyssnar på mötet och skriver ner det viktigaste"]);
    expect(st.sentence).toBe(1);
    st = followHeard(st, script, "Simons lyssnar på mötet och skriver ner det viktigaste. Beslut");
    expect(st).toMatchObject({ sentence: 1, word: 0, matched: 1 });
    // And one with more words ("sjutton" heard as "sju ton"): the old words still don't count again.
    let st2 = feed(script, [S1, `${S1} Beslut hamnar hos rätt person och sjutton möten senare finns allt kvar`]);
    expect(st2.sentence).toBe(2);
    st2 = followHeard(st2, script, `${S1} Beslut hamnar hos rätt person och sju ton möten senare finns allt kvar. Whether`);
    expect(st2).toMatchObject({ sentence: 2, word: 0, matched: 1 });
  });
});

describe("followMessage: the realtime messages into one transcript", () => {
  const empty: Heard = { committed: "", partial: "" };
  it("a partial replaces the last; a commit (with or without a segment index) keeps its text and the partial starts over", () => {
    let h = followMessage(empty, partial("Simon sägs"))!;
    h = followMessage(h, partial("Simon sägs lyssnar"))!;
    expect(heardText(h)).toBe("Simon sägs lyssnar");
    h = followMessage(h, commit("Simon sägs lyssnar på."))!;
    expect(h).toEqual({ committed: "Simon sägs lyssnar på.", partial: "" });
    h = followMessage(h, partial("Mötet"))!;
    expect(heardText(h)).toBe("Simon sägs lyssnar på. Mötet");
    h = followMessage(h, JSON.stringify({ message_type: "committed_transcript", text: "Mötet och", segment_index: 1 }))!;
    expect(heardText(h)).toBe("Simon sägs lyssnar på. Mötet och");
  });
  it("anything else is not a transcript", () => {
    expect(followMessage(empty, JSON.stringify({ message_type: "session_started" }))).toBeNull();
    expect(followMessage(empty, "not json")).toBeNull();
    expect(followMessage(empty, "null")).toBeNull();
  });
});
