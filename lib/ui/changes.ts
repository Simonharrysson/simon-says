// When this tab last learnt that data changed: it sent a write (components/views/Freshness.tsx
// TrackWrites) or a live signal said something changed (lib/realtime/useMeetingSignals.ts). A page
// the router kept from before that moment is refreshed when it shows again (RefreshIfStale), so
// the 30 s client cache never hides a change this tab knows about. Browser only, no imports.

let lastChangeAt = 0;

/** Something changed now. */
export function noteChange(): void {
  lastChangeAt = Date.now();
}

/** When something last changed (0: never in this tab). */
export function lastChange(): number {
  return lastChangeAt;
}
