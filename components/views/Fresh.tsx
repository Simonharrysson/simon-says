import { randomUUID } from "node:crypto";
import { RefreshIfStale } from "./Freshness";

/**
 * Put on every signed-in page, with `renderedAt` stamped at the top of the page function (before
 * any read): a kept or prefetched copy of this render (the router's cache) is shown at once and
 * refreshed in the background when it may be out of date (components/views/Freshness.tsx).
 * `live`: the page shows live meeting state (the org page's Nästa möte card): a copy older than 30 s
 * is refreshed as it shows, not after it has settled. Server only.
 */
export function Fresh({ renderedAt, live = false }: { renderedAt: number; live?: boolean }) {
  return <RefreshIfStale renderId={randomUUID()} renderedAt={renderedAt} live={live} />;
}
