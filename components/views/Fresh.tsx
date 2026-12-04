import { randomUUID } from "node:crypto";
import { RefreshIfCached } from "./RefreshOnBack";

/**
 * Put on every signed-in page: when the router shows this render again from its cache (a link back
 * within `staleTimes.dynamic`), the page refreshes in the background (RefreshIfCached). Server only.
 */
export function Fresh() {
  return <RefreshIfCached renderId={randomUUID()} />;
}
