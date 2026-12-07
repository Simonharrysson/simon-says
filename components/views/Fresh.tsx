import { randomUUID } from "node:crypto";
import { RefreshIfStale } from "./Freshness";

/**
 * Put on every signed-in page: a kept or prefetched copy of this render (the router's cache) is
 * shown at once and refreshed in the background when it may be out of date
 * (components/views/Freshness.tsx). Server only.
 */
export function Fresh() {
  return <RefreshIfStale renderId={randomUUID()} renderedAt={Date.now()} />;
}
