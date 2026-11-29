import { OrgIcon } from "@/components/onboarding/OrgIcon";
import { cn } from "@/lib/utils";

/**
 * An org's small square mark (the switcher's rows and trigger): its square icon (0076), or its
 * first letter on a tint. Decorative: the name is always written next to it.
 */
export function OrgMark({ name, src, size = "sm", className }: { name: string; src?: string | null; size?: "xs" | "sm"; className?: string }) {
  return size === "xs" ? <OrgIcon name={name} src={src} size="xs" className={className} /> : <OrgIcon name={name} src={src} size="sm" className={cn("size-8 rounded-[7px] text-sm", className)} />;
}
