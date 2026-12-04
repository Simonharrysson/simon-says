import { randomUUID } from "node:crypto";
import { RefreshIfStale } from "./Freshness";

/**
 * Put on every signed-in page: a kept copy of this render (the router's cache: a link back within
 * 30 s, or back/forward) is refreshed in the background when it may be out of date
 * (components/views/Freshness.tsx). Server only.
 */
export function Fresh() {
  return <RefreshIfStale renderId={randomUUID()} />;
}
