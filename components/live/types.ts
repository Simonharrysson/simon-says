// Plain data shapes for the live meeting components. Task 7/11/12 map server and
// LiveStream state onto these; the components never fetch anything themselves.

/** Where the meeting is in its life, from the page's point of view. */
export type LivePhase =
  | "consent" // before Start: consent checkbox + Start
  | "starting" // Start pressed: asking for the mic, minting a token, creating the Doc
  | "name-round" // live, the name round is on
  | "live"
  | "paused"
  | "ending" // Stopp pressed: final pass running
  | "ended"
  | "resume" // an unfinished meeting was found: offer "Fortsätt mötet"
  | "error"; // could not get going again (e.g. 3 failed token requests)

/** Speaker labels are only unique within one ElevenLabs session. */
export interface SpeakerKey {
  elSessionId: string;
  speakerLabel: string;
}

export interface Speaker extends SpeakerKey {
  /** "Talare 2" style label as shown before a name is known. */
  label: string;
  /** Assigned name, or null when nobody has said who this is yet. */
  displayName: string | null;
  /** The name is a guess (name round clash, low confidence): show "Anna?" with confirm. */
  needsConfirm: boolean;
  /** Seconds this speaker has talked in the meeting, for ordering and the meter. */
  talkSeconds?: number;
  /** Röster: the name comes from a recognised voice (Konto → Din röst), not from a person. */
  byVoice?: boolean;
  /**
   * A video call (0097): the name comes from the side of the call this speaker is heard on: "mic"
   * (the person recording) or "tab" (the calendar's only other guest), not from a person.
   */
  byChannel?: "mic" | "tab";
  /**
   * The same person under other labels (another session after Pausa or a reconnect, or two
   * labels with the same name): their lines show under this entry, and a rename names them all.
   */
  aliases?: SpeakerKey[];
  /** The aliases with their own "Talare n", for "Inte samma person" (take one back out). */
  parts?: (SpeakerKey & { label: string })[];
  /**
   * Röster: other names this entry's lines carry by a recognised voice ("även Simon (röst)"), with
   * "Stämmer inte" to turn the voice off for the entry in this meeting.
   */
  alsoVoices?: string[];
  /** "Stämmer inte" was tapped: no voice names this entry in this meeting ("Röst avstängd · Ångra"). */
  voiceOff?: boolean;
}

/** Every key a speaker entry stands for: its own, then its aliases. */
export const speakerKeys = (s: Speaker): SpeakerKey[] => [{ elSessionId: s.elSessionId, speakerLabel: s.speakerLabel }, ...(s.aliases ?? [])];

export interface PersonOption {
  id: string;
  name: string;
}

/** What the user picked for a speaker: an existing person or a new name. */
export type SpeakerChoice = { personId: string; displayName: string } | { personId: null; displayName: string };

/** How naming a speaker went: saved, not a name (said to the user), or not saved (the list goes back). */
export type AssignResult = "ok" | "bad_name" | "failed";

export type ConnectionState = "ok" | "reconnecting" | "offline";

export const speakerKeyString = (k: SpeakerKey) => `${k.elSessionId}::${k.speakerLabel}`;
