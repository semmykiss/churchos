import { cn } from "@/lib/utils";

/**
 * Shepherd brand mark — a shepherd's crook (the staff) with an insight spark
 * floating in the crook's mouth. Replaces the generic lucide Sparkles icon so
 * the assistant has its own recognizable identity.
 *
 *   ShepherdMark   — bare icon, inherits currentColor (for chips/inline use)
 *   ShepherdAvatar — the brand-gradient tile + white mark (launchers, headers)
 */

export function ShepherdMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={cn("h-5 w-5", className)}>
      {/* crook: pole rising into the hook */}
      <path
        d="M13 21 L13 10 C13 6.2 11 4.2 8.8 4.2 C7 4.2 5.8 5.5 5.8 7.1 C5.8 8.4 6.7 9.3 7.9 9.3"
        stroke="currentColor"
        strokeWidth={2.1}
        strokeLinecap="round"
      />
      {/* insight spark — the AI, sitting in the crook's mouth */}
      <path
        d="M16.6 1.9 C17 3.4 17.7 4.1 19.2 4.5 C17.7 4.9 17 5.6 16.6 7.1 C16.2 5.6 15.5 4.9 14 4.5 C15.5 4.1 16.2 3.4 16.6 1.9 Z"
        fill="currentColor"
      />
    </svg>
  );
}

const AVATAR_SIZES = {
  xs: { tile: "h-5 w-5", mark: "h-3 w-3" },
  sm: { tile: "h-7 w-7", mark: "h-4 w-4" },
  md: { tile: "h-9 w-9", mark: "h-5 w-5" },
  lg: { tile: "h-14 w-14", mark: "h-7 w-7" },
} as const;

export function ShepherdAvatar({
  size = "md",
  shape = "full",
  className,
}: {
  size?: keyof typeof AVATAR_SIZES;
  shape?: "full" | "xl";
  className?: string;
}) {
  const s = AVATAR_SIZES[size];
  return (
    <span
      className={cn(
        "brand-gradient flex shrink-0 items-center justify-center text-primary-foreground shadow-sm",
        shape === "full" ? "rounded-full" : "rounded-2xl",
        s.tile,
        className,
      )}
    >
      <ShepherdMark className={s.mark} />
    </span>
  );
}
