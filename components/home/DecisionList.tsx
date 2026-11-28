import { MomentLink } from "./Moments";

/**
 * A meeting's decisions as a dashed list: the meeting page's "Beslut" and, while a meeting
 * without a Google Doc runs (0074), the live page's. A moment link only where the viewer may
 * follow it (`saidAtMs`; the meeting page's MomentsProvider around it).
 */
export function DecisionList({ items, labelledBy }: { items: { itemId: string; text: string; saidAtMs?: number | null }[]; labelledBy: string }) {
  return (
    <ul aria-labelledby={labelledBy} className="list-dash flex flex-col gap-2">
      {items.map((d) => (
        <li key={d.itemId} className="wrap-anywhere">
          {d.text}
          {d.saidAtMs != null && (
            <>
              {" "}
              <MomentLink itemId={d.itemId} saidAtMs={d.saidAtMs} className="-my-0.5 ml-0.5" />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
