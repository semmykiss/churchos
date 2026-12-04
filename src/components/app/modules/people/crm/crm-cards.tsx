"use client";

/**
 * People directory — the centre of the People workspace.
 *
 * Photo-forward editorial grid (cards) or dense table, fed by the existing
 * permission-scoped /people/v2 list. Selection, bulk actions, filters, saved
 * views and pagination all stay wired to the same server contract.
 */
import { Building2, Home, Loader2, Mail, MessageCircle, Phone, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorBlock, PersonAvatar, StageBadge } from "@/components/app/shared";
import { relLastSeen, waLink, type CrmPersonRow } from "./crm-shared";
import { cn } from "@/lib/utils";

interface CrmCardsProps {
  rows: CrmPersonRow[];
  totalCount: number;
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  error: unknown;
  hasNarrowing: boolean;
  selection?: Set<string> | null;
  onToggleRow?: (id: string) => void;
  onRowOpen: (row: CrmPersonRow) => void;
  onLoadMore: () => void;
  onClearNarrowing: () => void;
  emptyAction?: React.ReactNode;
}

function CardSkeleton() {
  return (
    <div className="rounded-2xl border border-border bg-surface p-4" aria-hidden>
      <div className="flex items-start gap-3">
        <Skeleton className="h-12 w-12 rounded-full" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-3 w-2/5" />
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      </div>
      <div className="mt-4 space-y-2">
        <Skeleton className="h-3.5 w-4/5" />
        <Skeleton className="h-3.5 w-3/5" />
      </div>
    </div>
  );
}

export function CrmCards(props: CrmCardsProps) {
  const { rows, totalCount, isLoading, isFetchingNextPage, hasNextPage, error, hasNarrowing, selection } = props;
  const selectEnabled = selection instanceof Set;

  if (error) return <ErrorBlock error={error} />;

  if (isLoading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" aria-busy="true" aria-label="Loading people">
        {Array.from({ length: 8 }).map((_, i) => <CardSkeleton key={i} />)}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-2xl border border-border bg-surface">
        <EmptyState
          icon={UserX}
          title={hasNarrowing ? "No people match" : "No people yet"}
          description={
            hasNarrowing
              ? "Nothing matches the current search and filters. Try loosening them."
              : "Add your first person to get started — they'll show up here instantly."
          }
          action={
            hasNarrowing ? (
              <Button type="button" variant="outline" onClick={props.onClearNarrowing}>Clear search & filters</Button>
            ) : (
              props.emptyAction
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
        role="list"
        aria-label="People directory cards"
      >
        {rows.map((row) => {
          const name = `${row.firstName} ${row.lastName}`;
          const wa = waLink(row.whatsappE164 ?? row.phoneE164);
          const seen = relLastSeen(row.lastAttendedAt);
          const selected = selectEnabled && selection!.has(row.id);

          return (
            <div
              key={row.id}
              role="listitem"
              tabIndex={0}
              aria-label={`Open ${name}`}
              onClick={() => props.onRowOpen(row)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  props.onRowOpen(row);
                }
              }}
              className={cn(
                "group relative flex cursor-pointer flex-col rounded-2xl border border-border bg-surface p-4 shadow-xs transition-all duration-150",
                "hover:-translate-y-0.5 hover:border-border-strong hover:shadow-md",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                selected && "ring-2 ring-primary",
              )}
            >
              {selectEnabled ? (
                <div
                  className={cn(
                    "absolute right-2.5 top-2.5 z-10 transition-opacity",
                    selected ? "opacity-100" : "opacity-0 focus-within:opacity-100 group-hover:opacity-100",
                  )}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <Checkbox
                    checked={selected}
                    onCheckedChange={() => props.onToggleRow?.(row.id)}
                    aria-label={`Select ${name}`}
                  />
                </div>
              ) : null}

              <div className={cn("flex items-start gap-3", selectEnabled && "pr-6")}>
                <PersonAvatar
                  name={name}
                  src={row.photoUrl}
                  className="h-12 w-12 text-sm ring-1 ring-black/5"
                  child={row.age != null && row.age < 13}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-display text-[15px] font-semibold tracking-tight text-ink">
                    {row.firstName} {row.lastName}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-ink-muted">
                    {row.preferredName
                      ? `Goes by ${row.preferredName}`
                      : row.age != null
                        ? `${row.age} years old`
                        : "Age not recorded"}
                  </p>
                  <div className="mt-1.5"><StageBadge stage={row.lifecycleStage} /></div>
                </div>
              </div>

              <dl className="mt-3.5 space-y-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <Mail className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden />
                  <span className={cn("truncate", row.email ? "text-ink-secondary" : "text-ink-muted")}>
                    {row.email ?? "No email"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Phone className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden />
                  <span className={cn("truncate", row.phoneDisplay ? "text-ink-secondary" : "text-ink-muted")}>
                    {row.phoneDisplay ?? "No phone"}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {row.household ? (
                    <Home className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden />
                  ) : (
                    <Building2 className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden />
                  )}
                  <span className={cn("truncate", row.household ? "text-ink-secondary" : "text-ink-muted")}>
                    {row.household?.name ?? "No household"}
                  </span>
                </div>
              </dl>

              {row.tags.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-1">
                  {row.tags.slice(0, 3).map((t) => (
                    <span key={t.id} className="rounded-full bg-surface-sunken px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                      {t.name}
                    </span>
                  ))}
                  {row.tags.length > 3 ? (
                    <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                      +{row.tags.length - 3}
                    </span>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-auto flex items-center gap-1 border-t border-border pt-2.5">
                <span className="min-w-0 flex-1 truncate text-[11px] text-ink-muted">
                  Seen {seen.text.toLowerCase()}
                  {(row.groups ?? []).length ? ` · ${(row.groups ?? []).length} group${(row.groups ?? []).length === 1 ? "" : "s"}` : ""}
                </span>
                <span className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  {row.phoneE164 ? (
                    <a
                      href={`tel:${row.phoneE164}`}
                      className="rounded-full p-1.5 text-ink-muted transition-colors hover:bg-surface-sunken hover:text-success focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`Call ${name}`}
                    >
                      <Phone className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  ) : null}
                  {wa ? (
                    <a
                      href={wa}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-full p-1.5 text-ink-muted transition-colors hover:bg-surface-sunken hover:text-success focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`WhatsApp ${name}`}
                    >
                      <MessageCircle className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  ) : null}
                  {row.email ? (
                    <a
                      href={`mailto:${row.email}`}
                      className="rounded-full p-1.5 text-ink-muted transition-colors hover:bg-surface-sunken hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`Email ${name}`}
                    >
                      <Mail className="h-3.5 w-3.5" aria-hidden />
                    </a>
                  ) : (
                    <span className="text-[10px] text-ink-muted">No contact</span>
                  )}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3 px-1">
        <p className="text-[11px] tabular-nums text-ink-muted">
          Showing {rows.length} of {totalCount}
          {hasNextPage ? "" : " · end of list"}
        </p>
        {hasNextPage ? (
          <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={props.onLoadMore}>
            {isFetchingNextPage ? <><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading…</> : "Load more people"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
