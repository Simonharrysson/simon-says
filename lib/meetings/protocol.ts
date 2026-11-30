// "Skriv inte i protokollet" on the start screen (one meeting, no Google Doc): its default. Pure.

/**
 * Why "Skriv inte i protokollet" is on before anyone touched it: the starter is not an admin
 * (someone else keeps the protokoll), or the förening's meeting folder already has today's Doc,
 * written by a person (the agenda step's suggestion; never one Simon Says prepared).
 */
export type ProtocolReason = { kind: "member" } | { kind: "human-doc"; name: string } | null;

/** The default of "Skriv inte i protokollet" on the start screen: on for a member who isn't an admin. */
export function protocolDefaultOn(isAdmin: boolean): boolean {
  return !isAdmin;
}

/**
 * Whether a human-written Doc found by the agenda step turns the switch on: only while nobody has
 * touched the switch, and never for a Doc Simon Says prepared (that one is made to be written in).
 */
export function humanDocTurnsOn(touched: boolean, found: { prepared: boolean } | null): boolean {
  return !touched && found !== null && !found.prepared;
}
