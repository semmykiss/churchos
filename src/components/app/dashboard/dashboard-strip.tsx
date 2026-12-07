"use client";

/**
 * Personal dashboard strip — saved per user in User.preferences.dashboard.
 * A small, honest widget set: KPI cards the viewer chooses and orders, a
 * saved date range for the trends widget, and one-click drill-through into
 * the module behind each number. Preferences merge additively with theme and
 * People CRM settings; nothing here widens permissions (the underlying report
 * is still fetched with the viewer's own reports.view).
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { useApiQuery } from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  ArrowDown, ArrowUp, BarChart3, Check, Eye, EyeOff, HandCoins, HeartHandshake,
  Settings2, TrendingUp, UserPlus, Users,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface StripReport {
  attendanceThisWeek: number;
  attendanceLastWeek: number;
  /** Church-wide giving totals only for finance/pastor-level access. */
  givingVisible: boolean;
  givingMtdCents: number;
  givingBudgetCents: number;
  firstTimeGuests: unknown[];
  followUpsPending: number;
  openCareCases: unknown[];
  newPeople30: { count: number };
}

type WidgetKey = "attendance" | "giving" | "guests" | "care" | "newpeople" | "trends";
type RangeKey = "7d" | "30d" | "90d";
interface DashboardPrefs { widgets?: WidgetKey[]; range?: RangeKey }

const ALL_WIDGETS: { key: WidgetKey; label: string; hint: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "attendance", label: "Attendance", hint: "This week vs last week → Reports", icon: Users },
  { key: "giving", label: "Giving MTD", hint: "Month to date + budget → Giving", icon: HandCoins },
  { key: "guests", label: "First-time guests", hint: "Follow-ups pending → People", icon: UserPlus },
  { key: "care", label: "Open care cases", hint: "Urgent cases → Care", icon: HeartHandshake },
  { key: "newpeople", label: "New people", hint: "Added in the last 30 days → People", icon: UserPlus },
  { key: "trends", label: "Trends", hint: "Attendance, giving and growth over the saved range", icon: BarChart3 },
];

const DEFAULTS: DashboardPrefs = {
  widgets: ["attendance", "giving", "guests", "care"],
  range: "30d",
};

const RANGE_META: Record<RangeKey, { label: string; weeks: number; months: number; days: number }> = {
  "7d": { label: "Last 7 days", weeks: 4, months: 1, days: 7 },
  "30d": { label: "Last 30 days", weeks: 12, months: 3, days: 30 },
  "90d": { label: "Last 90 days", weeks: 26, months: 6, days: 90 },
};

function money(cents: number) {
  return `₦${(cents / 100).toLocaleString("en-NG")}`;
}

function normalize(raw: DashboardPrefs | undefined): DashboardPrefs {
  const allowed = new Set(ALL_WIDGETS.map((w) => w.key));
  const widgets = Array.isArray(raw?.widgets)
    ? raw!.widgets!.filter((w) => allowed.has(w)).slice(0, ALL_WIDGETS.length)
    : [];
  return {
    widgets: widgets.length ? [...new Set(widgets)] : [...DEFAULTS.widgets!],
    range: raw?.range && RANGE_META[raw.range] ? raw.range : DEFAULTS.range!,
  };
}

export default function DashboardStrip({ report }: { report: StripReport }) {
  const qc = useQueryClient();
  const prefsQ = useApiQuery<{ preferences: { dashboard?: DashboardPrefs } }>(
    ["users", "preferences"], "/users/me/preferences",
  );
  const config = normalize(prefsQ.data?.preferences?.dashboard);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DashboardPrefs>(config);
  const [saving, setSaving] = useState(false);

  const range = RANGE_META[config.range!];
  const trendsQ = useApiQuery<{ series: { label: string; headcount: number }[] }>(
    ["reports", "attendance", range.weeks],
    `/reports/attendance?weeks=${range.weeks}`,
    { enabled: config.widgets!.includes("trends") },
  );
  const givingQ = useApiQuery<{ series: { label: string; totalCents: number }[] }>(
    ["reports", "giving", range.months],
    `/reports/giving?months=${range.months}`,
    { enabled: config.widgets!.includes("trends") && report.givingVisible !== false },
  );

  function go(module: string) {
    window.dispatchEvent(new CustomEvent("chms:navigate", { detail: module }));
  }

  function drag(key: WidgetKey, dir: -1 | 1) {
    setDraft((c) => {
      const list = [...(c.widgets ?? [])];
      const from = list.indexOf(key);
      const to = from + dir;
      if (from < 0 || to < 0 || to >= list.length) return c;
      [list[from], list[to]] = [list[to], list[from]];
      return { ...c, widgets: list };
    });
  }

  async function save() {
    setSaving(true);
    try {
      await api.post("/users/me/preferences", { dashboard: { widgets: draft.widgets, range: draft.range } });
      window.dispatchEvent(new Event("chms:session-refresh"));
      await qc.invalidateQueries({ queryKey: ["users", "preferences"] });
      toast.success("Dashboard saved.");
      setOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save your dashboard.");
    } finally { setSaving(false); }
  }

  const cards: Record<Exclude<WidgetKey, "trends">, { label: string; value: React.ReactNode; icon: React.ComponentType<{ className?: string }>; sub: string; module: string }> = {
    attendance: {
      label: "Attendance", value: report.attendanceThisWeek, icon: Users, module: "reports",
      sub: `${report.attendanceThisWeek - report.attendanceLastWeek >= 0 ? "+" : ""}${report.attendanceThisWeek - report.attendanceLastWeek} vs last week`,
    },
    giving: {
      label: "Giving MTD", value: money(report.givingMtdCents), icon: HandCoins, module: "giving",
      sub: report.givingBudgetCents > 0 ? `${Math.round((report.givingMtdCents / report.givingBudgetCents) * 100)}% of budget` : "Month to date",
    },
    guests: {
      label: "First-time guests", value: report.firstTimeGuests.length, icon: UserPlus, module: "people",
      sub: `${report.followUpsPending} follow-ups pending`,
    },
    care: {
      label: "Open care cases", value: report.openCareCases.length, icon: HeartHandshake, module: "care",
      sub: "Cases needing a visit or call",
    },
    newpeople: {
      label: "New people", value: report.newPeople30.count, icon: UserPlus, module: "people",
      sub: "Added in the last 30 days",
    },
  };

  const attendanceSeries = trendsQ.data?.series?.slice(-8) ?? [];
  const givingSeries = givingQ.data?.series?.slice(-6) ?? [];

  return (
    <Card>
      <CardContent className="px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-display text-[15px] font-semibold tracking-[-0.01em] text-ink">Your dashboard</p>
            <p className="mt-0.5 text-xs text-ink-muted">Arrange the numbers you check most. Saved to your account.</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="border-transparent bg-surface-sunken text-[10px] font-medium text-ink-muted">
              {range.label}
            </Badge>
            <Button variant="outline" size="sm" className="h-11 gap-1.5 lg:h-8" onClick={() => { setDraft(config); setOpen(true); }}>
              <Settings2 className="h-3.5 w-3.5" aria-hidden /> Customize
            </Button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {config.widgets!.filter((w): w is Exclude<WidgetKey, "trends"> =>
            w !== "trends" && (report.givingVisible !== false || w !== "giving")).map((key) => {
            const card = cards[key];
            const Icon = card.icon;
            return (
              <button
                key={key}
                type="button"
                onClick={() => go(card.module)}
                className="group rounded-xl border border-border bg-surface p-4 text-left transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-xs focus-visible:outline-2 focus-visible:outline-primary"
                aria-label={`${card.label}: ${card.value}. Open ${card.module}.`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">{card.label}</span>
                  <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                </div>
                <span className="mt-2 block font-display text-2xl font-semibold tabular-nums leading-none tracking-[-0.02em] text-ink">{card.value}</span>
                <span className="mt-1.5 block truncate text-xs text-ink-muted">{card.sub}</span>
              </button>
            );
          })}
        </div>

        {config.widgets!.includes("trends") ? (
          <div className={cn("mt-4 grid gap-4 border-t border-border pt-4", report.givingVisible !== false && "md:grid-cols-2")}>
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                <TrendingUp className="h-3.5 w-3.5" aria-hidden /> Attendance trend
              </p>
              <div className="mt-2 flex h-16 items-end justify-start gap-1.5" aria-label="Attendance by week">
                {attendanceSeries.length === 0 ? (
                  <span className="self-center text-xs text-ink-muted">No attendance data in this range.</span>
                ) : (
                  <>
                    {attendanceSeries.map((p, i) => (
                      <span
                        key={`${p.label}-${i}`}
                        className="w-5 flex-none rounded-t-sm bg-info/70 transition-all"
                        style={{ height: `${Math.max(12, Math.min(100, (p.headcount / Math.max(1, ...attendanceSeries.map((x) => x.headcount))) * 100))}%` }}
                        title={`${p.label}: ${p.headcount}`}
                      />
                    ))}
                    <span className="ml-auto pb-1 text-xs font-semibold tabular-nums text-ink">
                      {attendanceSeries[attendanceSeries.length - 1].headcount}
                      <span className="ml-1 font-normal text-ink-muted">last</span>
                    </span>
                  </>
                )}
              </div>
            </div>
            {report.givingVisible !== false ? (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                <HandCoins className="h-3.5 w-3.5" aria-hidden /> Giving trend
              </p>
              <div className="mt-2 flex h-16 items-end justify-start gap-1.5" aria-label="Giving by month">
                {givingSeries.length === 0 ? (
                  <span className="self-center text-xs text-ink-muted">No giving data in this range.</span>
                ) : (
                  <>
                    {givingSeries.map((p, i) => (
                      <span
                        key={`${p.label}-${i}`}
                        className="w-5 flex-none rounded-t-sm bg-success/70 transition-all"
                        style={{ height: `${Math.max(12, Math.min(100, (p.totalCents / Math.max(1, ...givingSeries.map((x) => x.totalCents))) * 100))}%` }}
                        title={`${p.label}: ${money(p.totalCents)}`}
                      />
                    ))}
                    <span className="ml-auto pb-1 text-xs font-semibold tabular-nums text-ink">
                      {money(givingSeries[givingSeries.length - 1].totalCents)}
                      <span className="ml-1 font-normal text-ink-muted">last</span>
                    </span>
                  </>
                )}
              </div>
            </div>
            ) : null}
            <button type="button" onClick={() => go("reports")} className="md:col-span-2 text-left text-xs font-medium text-primary underline decoration-dotted underline-offset-2">
              Open Reports for the full breakdown →
            </button>
          </div>
        ) : null}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Customize your dashboard</DialogTitle>
            <DialogDescription>Choose the cards you see, their order, and the range used by trends.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {ALL_WIDGETS.filter((w) => report.givingVisible !== false || w.key !== "giving").map((w, i) => {
              const on = draft.widgets!.includes(w.key);
              const Icon = w.icon;
              const rank = draft.widgets!.indexOf(w.key);
              return (
                <div key={w.key} className={cn("flex items-center gap-3 rounded-lg border p-2.5", on ? "border-border bg-surface" : "border-transparent bg-surface-sunken/60")}>
                  <button
                    type="button"
                    aria-label={on ? `Hide ${w.label}` : `Show ${w.label}`}
                    aria-pressed={on}
                    onClick={() => setDraft((c) => ({
                      ...c,
                      widgets: on ? c.widgets!.filter((k) => k !== w.key) : [...c.widgets!, w.key],
                    }))}
                    className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-md border", on ? "border-primary bg-primary text-primary-foreground" : "border-border text-ink-muted")}
                  >
                    {on ? <Check className="h-3.5 w-3.5" aria-hidden /> : w.key === "trends" ? <BarChart3 className="h-3.5 w-3.5" aria-hidden /> : <EyeOff className="h-3.5 w-3.5" aria-hidden />}
                  </button>
                  <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">{w.label}</p>
                    <p className="truncate text-xs text-ink-muted">{w.hint}</p>
                  </div>
                  {on ? (
                    <div className="flex shrink-0 flex-col gap-0.5">
                      <button type="button" aria-label={`Move ${w.label} up`} disabled={rank === 0} className="rounded p-0.5 text-ink-muted hover:bg-accent disabled:opacity-30" onClick={() => drag(w.key, -1)}>
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                      </button>
                      <button type="button" aria-label={`Move ${w.label} down`} disabled={rank === draft.widgets!.length - 1} className="rounded p-0.5 text-ink-muted hover:bg-accent disabled:opacity-30" onClick={() => drag(w.key, 1)}>
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                      </button>
                    </div>
                  ) : null}
                  <span className="w-4 shrink-0 text-center text-[10px] tabular-nums text-ink-muted">{on ? rank + 1 : i + 1}</span>
                </div>
              );
            })}
          </div>
          <div className="space-y-1.5 pt-2">
            <label className="text-xs font-semibold uppercase tracking-wider text-ink-muted" htmlFor="dash-range">Trends range</label>
            <Select value={draft.range} onValueChange={(v) => setDraft((c) => ({ ...c, range: v as RangeKey }))}>
              <SelectTrigger id="dash-range"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(RANGE_META) as RangeKey[]).map((r) => <SelectItem key={r} value={r}>{RANGE_META[r].label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" disabled={saving || draft.widgets!.length === 0} onClick={() => void save()}>
              <Eye className="h-4 w-4" aria-hidden /> {saving ? "Saving…" : "Save dashboard"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
