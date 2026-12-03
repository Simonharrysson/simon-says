import { MomentLink } from "./Moments";

/**
 * A meeting's decisions as a list, each "✓ <decision>" in bold (as in the Doc): the meeting page's "Beslut" and, while a meeting
 * without a Google Doc runs (0074), the live page's. A moment link only where the viewer may
 * follow it (`saidAtMs`; the meeting page's MomentsProvider around it).
 */
export function DecisionList({ items, labelledBy }: { items: { itemId: string; text: string; saidAtMs?: number | null }[]; labelledBy: string }) {
  return (
    <ul aria-labelledby={labelledBy} className="flex flex-col gap-2">
      {items.map((d) => (
        <li key={d.itemId} className="group/line relative pl-5 font-semibold wrap-anywhere">
          <span aria-hidden="true" className="absolute left-0 text-green">
            ✓
          </span>
          {/* A person's edited Doc line keeps our "✓ ": never show it twice. */}
          {d.text.replace(/^✓\s*/, "")}
          {d.saidAtMs != null && (
            <>
              {" "}
              <MomentLink itemId={d.itemId} saidAtMs={d.saidAtMs} reveal className="-my-0.5 ml-0.5" />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
