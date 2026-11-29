import { monogram } from "@/lib/orgs/icon";
import { cn } from "@/lib/utils";

/** Fixed square sizes (px) and their corner radius (~22%, like Slack's workspace icon). */
const box = {
  xs: "size-6 rounded-[6px] text-2xs",
  sm: "size-9 rounded-[8px] text-sm",
  md: "size-12 rounded-[11px] text-lg",
  lg: "size-28 rounded-[24px] text-4xl",
} as const;
export const ICON_PX = { xs: 24, sm: 36, md: 48, lg: 112 } as const;
export type OrgIconSize = keyof typeof box;

/**
 * The org's icon (Slack-style, 0076): ONE square, rounded, at a fixed size, never a wide slot; the
 * name is always written next to it, so the icon is decorative. No tile, ring or padding: the
 * icon's own background (picked in "Redigera ikon") decides how it looks in light and dark.
 * Logos from before 0076 (not square) sit whole inside the same square. No icon: the first
 * letter on a quiet tint. The size is in the server HTML, so nothing shifts when it loads.
 */
export function OrgIcon({ name, src, size = "sm", className }: { name: string; src?: string | null; size?: OrgIconSize; className?: string }) {
  const cls = cn("grid flex-none place-items-center overflow-hidden", box[size], className);
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a private, member-checked route; next/image would proxy it
      <img src={src} alt="" aria-hidden="true" width={ICON_PX[size]} height={ICON_PX[size]} decoding="async" loading={size === "sm" ? "lazy" : undefined} data-org-icon className={cn(cls, "object-contain")} />
    );
  }
  return (
    <span className={cn(cls, "bg-sunk font-semibold text-ink-2")} aria-hidden="true" data-org-monogram>
      {monogram(name)}
    </span>
  );
}
