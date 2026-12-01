// Röster (0081): which name a transcript line (or a speaker on the live page) gets. Pure.
//
//   0. a line's own voice at confidence ≥ VOICE_OVER_HUMAN (85): it beats even a person's naming of
//      the label, because labels mix people and this voice was checked on this very line (never on
//      a label a person split off, and never from a whole label's voice: that has no confidence);
//   1. a name a person gave on the live page (speaker_map, named_by 'human'; null = before 0081;
//      never one still waiting for "Stämmer");
//   2. a recognised voice (confidence ≥ 70);
//   3. the name round (speaker_map, named_by 'round');
//   4. a voice suggestion (50–69): shown as "Simon?" to confirm, never used as a fact;
//   5. the ElevenLabs label.

import type { VoiceLevel } from "./align";

/** A line's own voice at least this sure names the line over a person's naming of its label. */
export const VOICE_OVER_HUMAN = 85;

export interface LabelName {
  /** The label's name (speaker_map, through merges), or null when it has none. */
  name: string | null;
  namedBy?: "human" | "round" | null;
  /** The name is a guess (needs a "Stämmer"). */
  needsConfirm?: boolean;
  personId?: string | null;
  /** "Inte samma person" (0084): a person took this label out of a merge; no voice names it. */
  split?: boolean;
}

export interface VoiceName {
  name: string;
  personId: string | null;
  level: VoiceLevel;
  /** The line's own voice confidence (0–100); absent for a whole label's voice. */
  confidence?: number;
}

export type NameSource = "human" | "voice" | "round" | "suggest" | "label";

export interface PickedName {
  /** null: no name (show the label). */
  name: string | null;
  source: NameSource;
  needsConfirm: boolean;
  personId: string | null;
}

export function pickName(label: LabelName, voice?: VoiceName | null): PickedName {
  const named = Boolean(label.name);
  // A line's own voice, very sure: over any name of its label (labels mix people), never on a
  // label a person split off.
  if (!label.split && voice?.level === "match" && typeof voice.confidence === "number" && voice.confidence >= VOICE_OVER_HUMAN) {
    return { name: voice.name, source: "voice", needsConfirm: false, personId: voice.personId };
  }
  // A guess waiting for "Stämmer" is never a person's word, whoever wrote it.
  const human = named && label.namedBy !== "round" && !label.needsConfirm;
  if (human) return { name: label.name, source: "human", needsConfirm: false, personId: label.personId ?? null };
  // A person's "Inte samma person" is their word too: the label stays as it is, voice or not.
  if (label.split) return { name: null, source: "label", needsConfirm: false, personId: null };
  if (voice?.level === "match") return { name: voice.name, source: "voice", needsConfirm: false, personId: voice.personId };
  if (named) return { name: label.name, source: "round", needsConfirm: Boolean(label.needsConfirm), personId: label.personId ?? null };
  if (voice?.level === "suggest") return { name: voice.name, source: "suggest", needsConfirm: true, personId: voice.personId };
  return { name: null, source: "label", needsConfirm: false, personId: null };
}
