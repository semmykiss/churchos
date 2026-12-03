"use client";

/**
 * Unified calendar — a read-only agenda across services (events), meetings
 * the viewer may see, and serving assignments. One server read per window;
 * each source is permission-gated there, and "My calendar" stays entirely
 * client-side (the payload never contains attendee or donor data).
 */
import { useMemo, useState } from "react";
import { useApiQuery, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from "@/components/app/shared";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  CalendarDays, CalendarRange, ChevronLeft, ChevronRight, Clock, MapPin, Plus, Users,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface CalendarItem {
  id: string;
  kind: "event" | "meeting" | "serving";
  title: string;
  start: string;
  end: string;
  subtitle: string | null;
  module: "events" | "meetings" | "volunteers";
  mine: boolean;
  status: string | null;
}

type Kind = CalendarItem["kind"];
const KIND_STYLE: Record<Kind, { chip: string; dot: string; label: string }> = {
  event: { chip: "border-info/25 bg-info-bg text-info", dot: "bg-info", label: "Service / event" },
  meeting: { chip: "border-violet/25 bg-violet-bg text-violet", dot: "bg-violet", label: "Meeting" },
  serving: { chip: "border-success/25 bg-success-bg text-success", dot: "bg-success", label: "Serving" },
};

const DAY = 24 * 3600_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function windowFor(date: Date, view: "month" | "agenda") {
  if (view === "agenda") {
    const from = startOfDay(date);
    return { from, to: new Date(from.getTime() + 14 * DAY) };
  }
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const gridStart = new Date(first);
  gridStart.setDate(1 - first.getDay());
  const nextMonth = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  const gridEnd = new Date(nextMonth);
  gridEnd.setDate(nextMonth.getDate() + (6 - nextMonth.getDay()));
  // inclusive end — add one day so the last cell is covered
  return { from: gridStart, to: new Date(gridEnd.getTime() + DAY) };
}

function within(item: CalendarItem, day: Date) {
  const d = startOfDay(new Date(item.start));
  return isoDay(d) === isoDay(day);
}

export default function CalendarModule() {
  const [cursor, setCursor] = useState(() => new Date());
  const [view, setView] = useState<"month" | "agenda">("month");
  const [mineOnly, setMineOnly] = useState(false);
  const [sources, setSources] = useState<Record<Kind, boolean>>({ event: true, meeting: true, serving: true });

  const { from, to } = useMemo(() => windowFor(cursor, view), [cursor, view]);
  const q = useApiQuery<{ items: CalendarItem[] }>(
    ["calendar", isoDay(from), isoDay(to)],
    `/calendar?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
  );
  const items = (q.data?.items ?? []).filter(
    (i) => sources[i.kind] && (!mineOnly || i.mine),
  );

  function shift(dir: -1 | 1) {
    setCursor((c) => {
      const d = new Date(c);
      if (view === "month") d.setMonth(d.getMonth() + dir);
      else d.setDate(d.getDate() + 7 * dir);
      return d;
    });
  }

  function openItem(item: CalendarItem) {
    window.dispatchEvent(new CustomEvent("chms:navigate", { detail: item.module }));
  }

  const title = view === "month"
    ? cursor.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
    : `${startOfDay(cursor).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} – ${new Date(startOfDay(cursor).getTime() + 13 * DAY).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Calendar"
        description="Every date in one place — services, meetings and serving, with the consent and privacy rules each module already enforces."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="icon" className="h-11 w-11 lg:h-9 lg:w-9" aria-label="Previous period" onClick={() => shift(-1)}>
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </Button>
            <Button variant="outline" size="sm" className="h-11 lg:h-9" onClick={() => setCursor(new Date())}>Today</Button>
            <Button variant="outline" size="icon" className="h-11 w-11 lg:h-9 lg:w-9" aria-label="Next period" onClick={() => shift(1)}>
              <ChevronRight className="h-4 w-4" aria-hidden />
            </Button>
            <div className="flex rounded-lg border border-border p-0.5">
              {(["month", "agenda"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                    view === v ? "bg-primary text-primary-foreground" : "text-ink-muted hover:text-ink",
                  )}
                >
                  {v}
                </button>
              ))}
            </div>
            <Button variant="outline" size="sm" className="h-11 gap-1.5 lg:h-9" onClick={() => window.dispatchEvent(new CustomEvent("chms:navigate", { detail: "events" }))}>
              <Plus className="h-3.5 w-3.5" aria-hidden /> New event
            </Button>
          </div>
        }
      />

      {/* filters */}
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-1 font-display text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</p>
        {(Object.keys(KIND_STYLE) as Kind[]).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={sources[kind]}
            onClick={() => setSources((s) => ({ ...s, [kind]: !s[kind] }))}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
              sources[kind] ? KIND_STYLE[kind].chip : "border-border bg-surface text-ink-muted",
            )}
          >
            <span className={cn("h-1.5 w-1.5 rounded-full", sources[kind] ? KIND_STYLE[kind].dot : "bg-border-strong")} aria-hidden />
            {KIND_STYLE[kind].label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={mineOnly}
          onClick={() => setMineOnly((v) => !v)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
            mineOnly ? "border-primary bg-primary/5 text-primary" : "border-border bg-surface text-ink-muted hover:text-ink",
          )}
        >
          <Users className="h-3.5 w-3.5" aria-hidden /> My calendar
        </button>
      </div>

      {q.isLoading ? (
        <LoadingBlock label="Loading your calendar." />
      ) : q.error ? (
        <ErrorBlock error={q.error} />
      ) : items.length === 0 && view === "agenda" ? (
        <Card><CardContent className="p-6">
          <EmptyState icon={CalendarRange} title="Nothing in the next two weeks" description="Try another period, turn on more sources, or schedule something." />
        </CardContent></Card>
      ) : view === "month" ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface shadow-xs">
          <div className="grid min-w-[760px] grid-cols-7 border-b border-border bg-surface-sunken/60">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
              <div key={d} className="px-2 py-2 text-center text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{d}</div>
            ))}
          </div>
          <MonthGrid from={from} to={to} items={items} today={new Date()} onOpen={openItem} />
        </div>
      ) : (
        <AgendaList items={items} onOpen={openItem} />
      )}
    </div>
  );
}

function MonthGrid({
  from, to, items, today, onOpen,
}: {
  from: Date; to: Date; items: CalendarItem[]; today: Date; onOpen: (i: CalendarItem) => void;
}) {
  const weeks: Date[][] = [];
  let week: Date[] = [];
  for (let d = new Date(from); d < to; d = new Date(d.getTime() + DAY)) {
    week.push(new Date(d));
    if (week.length === 7) { weeks.push(week); week = []; }
  }
  if (week.length) weeks.push(week);

  return (
    <div>
      {weeks.map((w, i) => (
        <div key={i} className="grid grid-cols-7 border-b border-border last:border-b-0">
          {w.map((day) => {
            const dayItems = items.filter((item) => within(item, day));
            const isToday = isoDay(day) === isoDay(today);
            const inMonth = day.getMonth() === today.getMonth();
            return (
              <div key={isoDay(day)} className={cn("min-h-[104px] border-r border-border/60 p-1.5 last:border-r-0", !inMonth && "bg-surface-sunken/30")}>
                <span className={cn(
                  "inline-grid h-6 w-6 place-items-center rounded-full text-xs font-medium tabular-nums",
                  isToday ? "bg-primary font-semibold text-primary-foreground" : inMonth ? "text-ink" : "text-ink-muted",
                )}>
                  {day.getDate()}
                </span>
                <div className="mt-1 space-y-1">
                  {dayItems.slice(0, 3).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onOpen(item)}
                      title={`${item.title} · ${new Date(item.start).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`}
                      className={cn("block w-full truncate rounded-md border px-1.5 py-1 text-left text-[11px] font-medium", KIND_STYLE[item.kind].chip)}
                    >
                      {item.title}
                    </button>
                  ))}
                  {dayItems.length > 3 ? (
                    <span className="block px-1 text-[10px] text-ink-muted">+{dayItems.length - 3} more</span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function AgendaList({ items, onOpen }: { items: CalendarItem[]; onOpen: (i: CalendarItem) => void }) {
  const byDay = new Map<string, CalendarItem[]>();
  for (const item of items) {
    const key = isoDay(new Date(item.start));
    byDay.set(key, [...(byDay.get(key) ?? []), item]);
  }
  return (
    <div className="space-y-5">
      {[...byDay.entries()].map(([day, dayItems]) => (
        <section key={day} className="space-y-2">
          <h2 className="font-display text-sm font-semibold text-ink">
            {new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
          </h2>
          <Card>
            <CardContent className="divide-y px-4 py-1">
              {dayItems.map((item) => (
                <button key={item.id} type="button" onClick={() => onOpen(item)} className="flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-surface-sunken/50">
                  <span className={cn("h-9 w-1 shrink-0 rounded-full", KIND_STYLE[item.kind].dot)} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{item.title}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden />{new Date(item.start).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
                      {item.subtitle ? <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" aria-hidden />{item.subtitle}</span> : null}
                      {item.mine ? <Badge variant="outline" className="border-transparent bg-primary/5 text-[10px] text-primary">Mine</Badge> : null}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                </button>
              ))}
            </CardContent>
          </Card>
        </section>
      ))}
    </div>
  );
}
