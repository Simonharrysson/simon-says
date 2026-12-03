import { SharedMeetingView } from "@/components/share/SharedMeetingView";

/** Malformed, unknown, revoked or gone: all the same, and quiet (a 404 status). */
export default function SharedMeetingNotFound() {
  return <SharedMeetingView state="gone" />;
}
