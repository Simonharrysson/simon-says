import { describe, expect, it } from "vitest";
import { followHeard, followPause, initialFollow, makeScript, STALL_PAUSE_MS, tokens, type FollowState, type Script } from "./follow";

// The real sentences of Konto → "Din röst" (lib/i18n/messages/sv/account.json) and transcripts
// shaped like ElevenLabs' realtime partials (measured 2026-12-06: cumulative within a segment,
// revised as it goes, "sjutton" sometimes "17", "Says" heard as "sägs").
const S1 = "Simon Says lyssnar på mötet och skriver ner det viktigaste.";
const S2 = "Beslut hamnar hos rätt person, och sjutton möten senare finns allt kvar.";
const S3 = "Whether it's a call at nine thirty or a workshop, it keeps track.";
const S4 = "My voice is mine, and I can delete it whenever I like.";
const T1 = "Hej Simon Says, det är jag som pratar nu, i min vanliga röst och takt.";
const T2 = "Jag läser ett par meningar till, så att du hinner höra vem jag är.";

const script = makeScript([S1, S2, S3, S4]);

/** Feed partials in order; the state after the last. */
function feed(s: Script, texts: string[], from: FollowState = initialFollow()): FollowState {
  return texts.reduce((st, text) => followHeard(st, s, text), from);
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

  it("nothing heard: no word is lit", () => {
    expect(followHeard(initialFollow(), script, "").word).toBe(-1);
    expect(followHeard(initialFollow(), script, "hm").word).toBe(-1);
  });

  it("the start, as ElevenLabs hears it: a stray first partial lights nothing, the first word lights at once", () => {
    // Measured 2026-12-07 (a synthetic voice played into the page): multilang's first partial on
    // half a word is often noise in another language ("嗯。", "Sí", "V"); the next one is the word.
    for (const stray of ["嗯。", "Sí", "Sí.", "V", "네."]) expect(followHeard(initialFollow(), script, stray).word).toBe(-1);
    const st = feed(script, ["Sí", "Simon"]);
    expect(st.word).toBe(0);
    // Never ahead: a half-heard word ("sä") is not yet "Says".
    expect(followHeard(st, script, "Simon sä").word).toBe(0);
    expect(feed(script, ["嗯。", "Simon", "Simon sä", "Simon sägs lyss"]).word).toBe(1);
  });

  it("the first words held while the transcript connects arrive at once: the cursor lands on the last of them, never past it", () => {
    // The audio of a reader who started before the connection was up, sent in one go.
    const st = feed(script, ["Simon Says lyssnar på mötet och"]);
    expect(st.word).toBe(5);
    expect(st.sentence).toBe(0);
  });

  it("lights the last word said, never one not said yet", () => {
    const st = feed(script, ["Simon", "Simon sägs lyssnar", "Simon sägs lyssnar på mö-"]);
    expect(st.sentence).toBe(0);
    // "Simon", "Says" (heard "sägs"), "lyssnar", "på": the cursor is on "på", not past it.
    expect(st.word).toBe(3);
  });

  it("a misheard word is skipped over, the cursor goes on from the next one it knows", () => {
    const st = feed(script, ["Simon Says lyssnar på mötet och skrivare ner det"]);
    expect(st.word).toBe(8);
  });

  it("a skipped word does not stop it", () => {
    const st = feed(script, ["Simon Says lyssnar mötet och skriver"]);
    expect(st.word).toBe(6);
  });

  it("a repeated word or a restart never moves it back, and never far ahead", () => {
    let st = feed(script, ["Simon Says lyssnar på mötet"]);
    expect(st.word).toBe(4);
    st = followHeard(st, script, "Simon Says lyssnar på mötet Simon Says");
    expect(st.word).toBe(4);
    // A revised, shorter partial: the cursor stays where it was.
    st = followHeard(st, script, "Simon Says lyssnar");
    expect(st.word).toBe(4);
  });

  it("a stray word far ahead in the sentence never jumps the cursor there", () => {
    // "det" is word 8; heard after "lyssnar" (word 2), it is too far ahead to count.
    const st = feed(script, ["Simon Says lyssnar det"]);
    expect(st.word).toBe(2);
  });

  it("reading ahead into the next sentence never counts before this one is read", () => {
    // Words of sentence 2 while the reader is early in sentence 1 do nothing.
    const st = feed(script, ["Simon Says beslut hamnar hos rätt person"]);
    expect(st.sentence).toBe(0);
    expect(st.word).toBe(1);
  });

  it("a sentence is done once most of it is read and the reader pauses", () => {
    let st = feed(script, ["Simon Says lyssnar på mötet och skriver ner det viktigaste."]);
    expect(st.sentence).toBe(0);
    expect(followPause(st, script, 200).sentence).toBe(0);
    st = followPause(st, script, 700);
    expect(st.sentence).toBe(1);
    expect(st.word).toBe(-1);
  });

  it("not enough of it read: a pause does not move on", () => {
    const st = feed(script, ["Simon Says lyssnar på"]);
    expect(followPause(st, script, 3000).sentence).toBe(0);
  });

  it("the last two words read count as done, even with words missed on the way", () => {
    const st = feed(script, ["Simon sägs lyss och det viktigaste"]);
    expect(followPause(st, script, 700).sentence).toBe(1);
  });

  it("read straight on without a pause: the next sentence takes over, with its words", () => {
    const st = feed(script, ["Simon Says lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos"]);
    expect(st.sentence).toBe(1);
    expect(st.word).toBe(2);
  });

  it("words of a finished sentence never count again in the next one", () => {
    let st = feed(script, ["Simon Says lyssnar på mötet och skriver ner det viktigaste."]);
    st = followPause(st, script, 800);
    // The same partial again (no new words yet), then a revision of it.
    st = followHeard(st, script, "Simon Says lyssnar på mötet och skriver ner det viktigaste.");
    st = followHeard(st, script, "Simon sägs lyssnar på mötet och skriver ner det viktigaste");
    expect(st).toMatchObject({ sentence: 1, word: -1 });
    st = followHeard(st, script, "Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar");
    expect(st).toMatchObject({ sentence: 1, word: 1 });
  });

  it("numbers: 'sjutton' heard as '17', 'nine thirty' as '9:30'", () => {
    let st = initialFollow();
    st = followHeard(st, script, S1);
    st = followPause(st, script, 800);
    st = followHeard(st, script, `${S1} Beslut hamnar hos rätt person och 17 möten`);
    expect(st).toMatchObject({ sentence: 1, word: 7 });
    st = followHeard(st, script, `${S1} Beslut hamnar hos rätt person och 17 möten senare finns allt kvar.`);
    st = followPause(st, script, 800);
    st = followHeard(st, script, `${S1} ${S2} Whether it's a call at 9:30 or`);
    expect(st).toMatchObject({ sentence: 2, word: 7 });
  });

  it("å, ä, ö heard without their marks still match, and the other way round", () => {
    const s = makeScript([T2]);
    const st = feed(s, ["jag laser ett par meningar till sa att du hinner hora"]);
    expect(st.word).toBe(10);
  });

  it("a committed segment and a new partial after it are read as one text", () => {
    const st = feed(script, ["Simon Says lyssnar på mötet", "Simon Says lyssnar på mötet och skriver"]);
    expect(st.word).toBe(6);
  });

  it("the test sentences: 'jag' twice is never taken for the later one too early", () => {
    const s = makeScript([T1, T2]);
    // "jag" is word 5 of T1 ("det är jag som"): heard early, it is that one, not the one in T2.
    const st = feed(s, ["Hej Simon Says det är jag"]);
    expect(st).toMatchObject({ sentence: 0, word: 5 });
  });

  it("all sentences read: done, and it stays done", () => {
    let st = initialFollow();
    let heard = "";
    for (const text of [S1, S2, S3, S4]) {
      heard = `${heard} ${text}`.trim();
      st = followHeard(st, script, heard);
      st = followPause(st, script, 800);
    }
    expect(st.sentence).toBe(4);
    expect(followHeard(st, script, `${heard} och lite till`).sentence).toBe(4);
    expect(followPause(st, script, 5000).sentence).toBe(4);
  });

  it("the transcript measured from ElevenLabs on the real sentences gets through all four", () => {
    // Synthetic voice, 2026-12-06: the English half heard poorly ("Vet her it's a call at night
    // heard the or workshop. It shapes track."), and still read to the end.
    const partials = [
      "Simon sägs lyssnar på mötet och skriver ner det viktigaste.",
      "Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person. Och sjutton",
      "Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person och 17 möten senare finns allt kvar.",
      'Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person och 17 möten senare finns allt kvar. "Vet her it\'s a call at night heard the or workshop. It shapes track.',
      'Simon sägs lyssnar på mötet och skriver ner det viktigaste. Beslut hamnar hos rätt person och 17 möten senare finns allt kvar. "Vet her it\'s a call at night heard the or workshop. It shapes track. My voice is mine and I can delete it whenever I like."',
    ];
    let st = initialFollow();
    for (const p of partials) {
      st = followHeard(st, script, p);
      st = followPause(st, script, 800);
    }
    expect(st.sentence).toBe(4);
  });

  it("knows how much of the sentence it has heard", () => {
    const st = feed(script, ["Simon Says lyssnar på mötet"]);
    expect(st.matched).toBe(5);
    expect(script.sentences[0].count).toBe(10);
  });

  it("heard poorly but read to the end: a long pause after enough voice moves on, never a dead end", () => {
    // Real ElevenLabs on a synthetic voice (2026-12-06): the English sentence came back as
    // "Vet her it's a call at night heard the or workshop. It shapes", so it was never "ready"; the
    // reader then waited, and the old cursor stayed there.
    const s = makeScript([S3, S4]);
    const st = feed(s, ["Vet her it's a call at night heard the or workshop. It shapes"]);
    expect(st).toMatchObject({ sentence: 0, ready: false });
    // A short pause, or a long one without enough voice for the sentence: wait.
    expect(followPause(st, s, 900, true).sentence).toBe(0);
    expect(followPause(st, s, 5000, false).sentence).toBe(0);
    // Enough voice for the sentence, then a long pause: on to the next.
    expect(followPause(st, s, STALL_PAUSE_MS, true)).toMatchObject({ sentence: 1, word: -1 });
  });

  it("a revised transcript with fewer words before the boundary never loses the next sentence's words", () => {
    // ElevenLabs first hears "Simon sägs", later revises it to one word, "Simons": the transcript
    // gets shorter before the point where sentence 1 ended.
    let st = feed(script, ["Simon sägs lyssnar på mötet och skriver ner det viktigaste"]);
    st = followPause(st, script, 800);
    expect(st.sentence).toBe(1);
    st = followHeard(st, script, "Simons lyssnar på mötet och skriver ner det viktigaste. Beslut");
    expect(st).toMatchObject({ sentence: 1, word: 0, matched: 1 });
    // And one with more words ("sjutton" heard as "sju ton"): the old words still don't count again.
    let st2 = feed(script, [S1, `${S1} Beslut hamnar hos rätt person och sjutton möten senare finns allt kvar`]);
    st2 = followPause(st2, script, 800);
    expect(st2.sentence).toBe(2);
    st2 = followHeard(st2, script, `${S1} Beslut hamnar hos rätt person och sju ton möten senare finns allt kvar. Whether`);
    expect(st2).toMatchObject({ sentence: 2, word: 0, matched: 1 });
  });
});
