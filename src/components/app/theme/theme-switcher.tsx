"use client";

/**
 * ThemeSwitcher — Light / Dark tiles + a "Match system" option.
 * Instant apply (no reload), keyboard operable, aria-labelled.
 * Used in the top-bar user menu and as a mini control on the login screen
 * (pass `variant="compact"` there).
 */
import { Check, Moon, Monitor, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import { THEMES, useTheme, type StoredTheme, type ThemeKey } from "./theme";

const THEME_ICONS: Record<ThemeKey, typeof Sun> = {
  "sanctuary-light": Sun,
  midnight: Moon,
};

/** Resolve a stored choice to the concrete theme it selects ("system" → OS). */
function resolveFor(stored: StoredTheme, resolved: ThemeKey, key: ThemeKey): boolean {
  return stored === "system" ? resolved === key : stored === key;
}

export function ThemeSwitcher({ className, variant = "menu" }: { className?: string; variant?: "menu" | "compact" }) {
  const { stored, resolved, setTheme } = useTheme();

  if (variant === "compact") {
    return (
      <div className={cn("flex items-center gap-1.5", className)} role="radiogroup" aria-label="Color theme">
        {THEMES.map((t) => {
          const Icon = THEME_ICONS[t.key];
          const active = resolveFor(stored, resolved, t.key);
          return (
            <button
              key={t.key}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={`${t.label} theme`}
              title={`${t.label} — ${t.hint}`}
              onClick={() => setTheme(t.key)}
              className={cn(
                "flex h-6 w-6 items-center justify-center rounded-full border transition-transform",
                active
                  ? "border-ring bg-accent text-accent-foreground ring-2 ring-ring/40 scale-110"
                  : "border-border-strong/60 text-ink-secondary hover:scale-110",
              )}
            >
              <Icon className="h-3 w-3" aria-hidden />
            </button>
          );
        })}
        <button
          type="button"
          role="radio"
          aria-checked={stored === "system"}
          aria-label="Match system theme"
          title="Match system"
          onClick={() => setTheme("system")}
          className={cn(
            "flex h-6 w-6 items-center justify-center rounded-full border transition-transform",
            stored === "system"
              ? "border-ring bg-accent text-accent-foreground ring-2 ring-ring/40 scale-110"
              : "border-border-strong/60 text-ink-secondary hover:scale-110",
          )}
        >
          <Monitor className="h-3 w-3" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div className={cn("space-y-2", className)} role="radiogroup" aria-label="Color theme">
      <p className="px-2 pb-0.5 pt-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-muted">Theme</p>
      <div className="grid grid-cols-2 gap-2">
        {THEMES.map((t) => {
          const Icon = THEME_ICONS[t.key];
          const active = resolveFor(stored, resolved, t.key);
          return (
            <button
              key={t.key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTheme(t.key)}
              className={cn(
                "group relative flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm transition-colors",
                active
                  ? "border-ring bg-accent text-accent-foreground ring-2 ring-ring/40"
                  : "border-border text-ink-secondary hover:bg-accent hover:text-accent-foreground",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="flex-1 text-left font-medium leading-tight">{t.label}</span>
              {active ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden /> : null}
            </button>
          );
        })}
      </div>
      <button
        type="button"
        role="radio"
        aria-checked={stored === "system"}
        onClick={() => setTheme("system")}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
          stored === "system"
            ? "border-ring bg-accent text-accent-foreground ring-2 ring-ring/40"
            : "border-border text-ink-secondary hover:bg-accent hover:text-accent-foreground",
        )}
      >
        <Monitor className="h-4 w-4 shrink-0" aria-hidden />
        <span className="flex-1 text-left leading-tight">
          Match system
          <span className="block text-[10.5px] leading-tight text-ink-muted">Follows your device setting</span>
        </span>
        {stored === "system" ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden /> : null}
      </button>
    </div>
  );
}
