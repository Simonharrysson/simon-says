import { Skeleton } from "@/components/ui/skeleton";
import { cardClass } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * The Möten tab's cards while they load (a first tab visit, the page's loading.tsx): the heading,
 * a month line and card-shaped placeholders in the same grid, so nothing moves when they arrive.
 */
export function MeetingCardsSkeleton({ cards = 4 }: { cards?: number }) {
  return (
    <div className="@container flex flex-col gap-4" aria-hidden="true" data-cards-skeleton>
      <Skeleton className="h-6 w-20" />
      <Skeleton className="h-3 w-28" />
      <div className="grid grid-cols-1 gap-3 @3xl:grid-cols-2">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className={cn(cardClass, "pointer-events-none flex h-[11.5rem] flex-col gap-3 p-5 max-[30rem]:p-4")}>
            <Skeleton className="h-3 w-32" />
            <Skeleton className={cn("h-5", i % 2 ? "w-[70%]" : "w-[85%]")} />
            <Skeleton className="mt-1 h-3.5 w-[90%]" />
            <Skeleton className="h-3.5 w-[65%]" />
            <Skeleton className="mt-auto h-3 w-36" />
          </div>
        ))}
      </div>
    </div>
  );
}
