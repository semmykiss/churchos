"use client";

/** Brand header shared by all no-login public pages (giving, RSVP, join).
 *  Logo comes from the church's org branding, not a stale embedded asset. */
export function PublicBrand({
  churchName,
  logoUrl,
  subtitle,
}: {
  churchName: string;
  logoUrl: string | null;
  subtitle?: string;
}) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-surface shadow-xs">
        {logoUrl ? (
          // Public served bytes come from the org branding endpoint — next/image
          // would need remote patterns and adds no value for a stable asset.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="font-display text-base font-semibold text-primary">
            {churchName.slice(0, 1).toUpperCase()}
          </span>
        )}
      </div>
      <div className="min-w-0">
        <p className="truncate font-display text-[15px] font-semibold tracking-[-0.01em] text-ink">{churchName}</p>
        <p className="text-[10px] font-medium uppercase tracking-[0.14em] text-ink-muted">
          {subtitle ?? "ChurchOS"}
        </p>
      </div>
    </div>
  );
}
