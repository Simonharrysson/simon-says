// Röster (0081): which name a transcript line (or a speaker on the live page) gets. Pure.
//
//   0. a line's own voice at confidence ≥ VOICE_OVER_HUMAN (85; since 0106 only with a clear lead over
//      the second-best voice, lib/voice/pick.ts OVER_HUMAN_MARGIN): it beats even a person's naming of
//      the label, because labels mix people and this voice was checked on this very line. Never on
//      a label a person split off, never from a whole label's voice (that has no confidence), and
//      never when the person the label was named for has an enrolled voice themselves (theirs
//      would have matched: the naming is probably right, and exclusive matching (one voice a line) can
//      hand a guest's line to an enrolled person who was silent in that chunk);
//   -  "Stämmer inte" on a voice (speaker_map.voice_off): no voice names the label or its lines.
//   1. a name a person gave on the live page (speaker_map, named_by 'human'; null = before 0081;
//      never one still waiting for "Stämmer");
//   1½. a clear self-introduction ("Hej, jag heter Miguel", lib/names/smart.ts: a known person, and
//      their own voice when they are enrolled; stored as named_by 'round' + name_source 'intro');
//   2. a recognised voice (confidence ≥ 70);
//   3. the name round (speaker_map, named_by 'round');
//   4. suggestions, shown as "Magnus?" to confirm and never used as a fact: being addressed
//      ("Magnus, du tar det?" and this label answered, speaker_map.suggested_name), then a voice
//      suggestion (50–69);
//   5. the ElevenLabs label.
//
// So: human > voice ≥ 85 > side (mic) > self-introduction > voice ≥ 70 > name round > suggestions
// (addressed, the tab's one guest, a voice 50–69) > label. Rule 0 (a LINE's own voice ≥ 85 over a
// person's naming of its LABEL) stays: it is about a line a mixed label got wrong, not the label.
//
// A video call's side (0097, lib/audio/channels.ts). The mic side is the person recording (certain);
// the tab side is "the others in the call", never the person recording, and SUGGESTED as the
// calendar's one other guest when there is exactly one (an invite is not proof of who joined).
// With a side (`ChannelName`):
//
//   0. as above (a line's own voice at ≥ 85), and it also beats the side's name, mic or tab;
//   1. a person's naming still wins (their word over everything, as before);
//   -  "Inte samma person": the label stays as it is;
//   1½. the mic side: the person recording, certain;
//   1¾. a self-introduction (never the name the side rules out);
//   2–3. a recognised voice, the name round: as above, but never the name the side rules out (the
//      tab side is never the person recording: such a name is dropped);
//   3½. suggestions: being addressed, then the tab side's one calendar guest, shown as "Bo?" to
//      confirm ("Stämmer");
//   4–5. a voice suggestion, the ElevenLabs label: as above (never a ruled-out name).
//
// Never a guess as a fact: a side without a known person names nobody; it only rules a name out.

import type { VoiceLevel } from "./align";

/** A line's own voice at least this sure names the line over a person's naming of its label. */
export const VOICE_OVER_HUMAN = 85;

export interface LabelName {
  /** The label's name (speaker_map, through merges), or null when it has none. */
  name: string | null;
  /** 'intro': a clear self-introduction (lib/names/cues.ts), certain but below a person's word. */
  namedBy?: "human" | "round" | "intro" | null;
  /** The name is a guess (needs a "Stämmer"). */
  needsConfirm?: boolean;
  personId?: string | null;
  /** "Inte samma person" (0084): a person took this label out of a merge; no voice names it. */
  split?: boolean;
  /** "Stämmer inte" on a voice (0087): no voice names this label or its lines. */
  voiceOff?: boolean;
  /** The person the label is named for has an enrolled voice in this meeting's org. */
  enrolled?: boolean;
  /** Being addressed ("Magnus, …" and this label answered): a suggestion only (speaker_map.suggested_name). */
  suggestion?: ChannelWho | null;
}

export interface VoiceName {
  name: string;
  personId: string | null;
  level: VoiceLevel;
  /** The line's own voice confidence (0–100); absent for a whole label's voice. */
  confidence?: number;
}

/** A person a call side stands for. */
export interface ChannelWho {
  name: string;
  personId: string | null;
}

/** A line's (or a label's) side of a video call, with who it is and who it can't be (0097). */
export interface ChannelName {
  channel: "mic" | "tab";
  /** Who this side is (mic: the person recording; tab: the calendar's one other guest). */
  who: ChannelWho | null;
  /** `who` is certain (the mic); false: a suggestion to confirm (the tab's calendar guest). */
  certain: boolean;
  /** Who this side certainly is NOT (tab: the person recording). */
  not: ChannelWho | null;
}

export type NameSource = "human" | "channel" | "voice" | "intro" | "round" | "addressed" | "suggest" | "label";

export interface PickedName {
  /** null: no name (show the label). */
  name: string | null;
  source: NameSource;
  needsConfirm: boolean;
  personId: string | null;
}

/** Rule 0: a line's own voice at ≥ VOICE_OVER_HUMAN that names the line over its label's name. */
export function voiceOverrides(label: LabelName, voice: VoiceName): boolean {
  if (label.split || label.voiceOff) return false;
  // The enrolled exception trusts a PERSON's naming. A self-introduction is someone's own claim: an
  // enrolled person's own strong voice on the line always beats an intro naming someone else.
  if (label.enrolled && label.namedBy !== "intro") return false;
  return voice.level === "match" && typeof voice.confidence === "number" && voice.confidence >= VOICE_OVER_HUMAN;
}

const normName = (s: string) => s.normalize("NFC").toLocaleLowerCase("sv").replace(/\s+/g, " ").trim();

/** The same person: by person id when both have one, else by name. */
export function samePerson(a: { name: string; personId?: string | null }, b: ChannelWho): boolean {
  if (a.personId && b.personId) return a.personId === b.personId;
  return normName(a.name) === normName(b.name);
}

/** A name shown with "?" to confirm, never used as a fact (notes, Taltid, attendance). */
export function isGuess(p: PickedName): boolean {
  return p.source === "suggest" || p.source === "addressed" || (p.source === "channel" && p.needsConfirm);
}

export function pickName(label: LabelName, voiceIn?: VoiceName | null, channel?: ChannelName | null): PickedName {
  const named = Boolean(label.name);
  // A name the call side rules out (0097) is no name for this line: not by voice, round or guess.
  const ruledOut = (n: { name: string; personId?: string | null }) => Boolean(channel?.not && samePerson(n, channel.not));
  const voiceKept = label.voiceOff ? null : voiceIn;
  const voice = voiceKept && !ruledOut(voiceKept) ? voiceKept : null;
  const sideWho = channel?.who ?? null;
  const verySure = voice?.level === "match" && typeof voice.confidence === "number" && voice.confidence >= VOICE_OVER_HUMAN;
  // A line's own voice, very sure: over any name of its label (labels mix people), see above.
  if (voice && voiceOverrides(label, voice)) return { name: voice.name, source: "voice", needsConfirm: false, personId: voice.personId };
  // A guess waiting for "Stämmer" is never a person's word, whoever wrote it.
  const human = named && label.namedBy !== "round" && label.namedBy !== "intro" && !label.needsConfirm;
  if (human) return { name: label.name, source: "human", needsConfirm: false, personId: label.personId ?? null };
  // A person's "Inte samma person" is their word too: the label stays as it is, voice or not.
  if (label.split) return { name: null, source: "label", needsConfirm: false, personId: null };
  // A very sure voice beats the side's name too (mic or tab).
  if (sideWho && verySure) return { name: voice!.name, source: "voice", needsConfirm: false, personId: voice!.personId };
  if (sideWho && channel!.certain) return { name: sideWho.name, source: "channel", needsConfirm: false, personId: sideWho.personId };
  // A clear self-introduction by this very label: certain, over a recognised voice and the round.
  if (named && label.namedBy === "intro" && !label.needsConfirm && !ruledOut({ name: label.name!, personId: label.personId })) {
    return { name: label.name, source: "intro", needsConfirm: false, personId: label.personId ?? null };
  }
  if (voice?.level === "match") return { name: voice.name, source: "voice", needsConfirm: false, personId: voice.personId };
  if (named && label.namedBy !== "intro" && !ruledOut({ name: label.name!, personId: label.personId })) {
    return { name: label.name, source: "round", needsConfirm: Boolean(label.needsConfirm), personId: label.personId ?? null };
  }
  // Being addressed: a suggestion to confirm ("Magnus?"), never a fact, never a ruled-out name.
  const addressed = label.suggestion && !named && !ruledOut(label.suggestion) ? label.suggestion : null;
  if (addressed) return { name: addressed.name, source: "addressed", needsConfirm: true, personId: addressed.personId };
  // The tab's calendar guest: who was invited, not proof of who joined: a suggestion to confirm.
  if (sideWho) return { name: sideWho.name, source: "channel", needsConfirm: true, personId: sideWho.personId };
  if (voice?.level === "suggest") return { name: voice.name, source: "suggest", needsConfirm: true, personId: voice.personId };
  return { name: null, source: "label", needsConfirm: false, personId: null };
}
