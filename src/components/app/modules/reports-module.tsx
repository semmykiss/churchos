"use client";

/**
 * Reports — an analytics workspace rather than a tab strip.
 *
 * Structure: gradient hero with a live "pulse" of this week's numbers, a
 * grouped section rail (congregation / operations / trust), a sticky report
 * bar with the period selector, then a focused dashboard per report. Every
 * number is computed by the same service that powers exports, and every
 * metric still has a published definition in the dictionary.
 */
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import type { SessionUser } from "@/lib/types";
import { api } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtMoney } from "@/lib/types";
import { toast } from "sonner";
import {
  ArrowDownRight, ArrowUpRight, ArrowRight, BarChart3, BookOpen, CalendarDays,
  CheckCircle2, Coins, Download, FileSpreadsheet, HeartHandshake, Mail, Search,
  Send, ShieldCheck, Sparkles, UserPlus, UsersRound,
} from "lucide-react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend,
  Line, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
  EmptyState, ErrorBlock, LoadingBlock, useApiQuery, type ModuleProps,
} from "@/components/app/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BoardReportsTab } from "@/components/app/reports/board-reports-tab";
import { DataHealthTab } from "@/components/app/reports/data-health-tab";

// ── local shapes (mirrors src/server/services/reports.ts) ───────────────────
interface AttendancePoint { weekStart: string; label: string; headcount: number; checkedIn: number; uniqueAdults: number; uniqueKids: number; }
interface AttendanceReport { series: AttendancePoint[]; byCampusByService: { name: string; avgHeadcount: number }[]; }
interface GivingReport {
  series: { month: string; label: string; totalCents: number; byFund: { fund: string; amountCents: number }[] }[];
  ytdCents: number; ytdLastYearCents: number; avgWeeklyCents: number;
  topFunds: { fund: string; totalCents: number }[];
  pledgeProgress: { campaign: string; pledgedCents: number; receivedCents: number; pct: number }[];
}
interface GroupsReport {
  groups: { id: string; name: string; leader: string | null; memberCount: number; capacity: number | null; fillRate: number | null; avgAttendance: number; absenteeCount: number }[];
  leaderless: string[]; joinRequestsPending: number;
}
interface VolunteersReport {
  fillRateNext4: number; noShowRate90: number;
  needsByRole: { role: string; confirmed: number; needed: number }[];
  health: { name: string; served90: number; declined: number; noShows: number; reliability: number }[];
}
interface NewPeopleReport {
  firstTime: { id: string; name: string; firstVisitAt: string; inGroup: boolean; followUpStatus: string }[];
  movedStages: { name: string; from: string | null; to: string; at: string }[];
  guestsToIntegrating: number;
}
interface MetricDefDTO { key: string; name: string; definition: string; formula: string; }
interface ThisWeekReport {
  attendanceThisWeek: number;
  attendanceLastWeek: number;
  firstTimeGuests: { id: string; name: string }[];
  followUpsPending: number;
  givingVisible: boolean;
  givingMtdCents: number;
  givingBudgetCents: number | null;
  givingLastMonthCents: number;
  upcomingSunday: { volunteersConfirmed: number; volunteersNeeded: number };
  newPeople30: { count: number };
}

// ── periods ──────────────────────────────────────────────────────────────────
const PERIOD_OPTIONS = {
  "4w": { label: "Last 4 weeks", weeks: 4, months: 1, days: 30 },
  "12w": { label: "Last 12 weeks", weeks: 12, months: 3, days: 90 },
  "6m": { label: "Last 6 months", weeks: 26, months: 6, days: 180 },
  "12m": { label: "Last 12 months", weeks: 52, months: 12, days: 365 },
} as const;
type PeriodValue = keyof typeof PERIOD_OPTIONS;
type PeriodCfg = { value: PeriodValue; label: string; weeks: number; months: number; days: number };

const PERIOD_TABS = new Set(["attendance", "giving", "new-people"]);
const DEFAULT_PERIOD: Record<string, PeriodValue> = {
  attendance: "12w",
  giving: "12m",
  "new-people": "12m",
};
const EXPORTABLE_TABS = new Set(["attendance", "giving", "groups", "volunteers", "new-people", "data-health"]);

function periodFor(tab: string, value: PeriodValue): PeriodCfg {
  return { value, ...PERIOD_OPTIONS[value] };
}
function periodQuery(tab: string, p: PeriodCfg): [string, string] | null {
  if (tab === "attendance") return ["weeks", String(p.weeks)];
  if (tab === "giving") return ["months", String(p.months)];
  if (tab === "new-people") return ["days", String(p.days)];
  return null;
}

// ── helpers ──────────────────────────────────────────────────────────────────
const CHART_AXIS = { fontSize: 11, tickLine: false, axisLine: false } as const;
const CHART_TICK = { fill: "var(--text-muted)", fontSize: 11 } as const;
const CHART_TOOLTIP = {
  borderRadius: 10,
  border: "1px solid var(--border)",
  background: "var(--surface)",
  boxShadow: "0 8px 24px rgba(15,23,42,0.10)",
  fontSize: 12,
} as const;
const CHART_COLORS = ["var(--chart-1)", "var(--chart-4)", "var(--chart-3)", "var(--chart-5)", "var(--chart-2)"];

function kMoney(cents: number): string {
  const naira = cents / 100;
  if (Math.abs(naira) >= 1_000_000) return `₦${(naira / 1_000_000).toFixed(1)}m`;
  if (Math.abs(naira) >= 1000) return `₦${(naira / 1000).toFixed(1)}k`;
  return `₦${Math.round(naira)}`;
}
function avg(nums: number[]): number {
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
}
function pctTone(v: number): "positive" | "warning" | "negative" {
  return v >= 90 ? "positive" : v >= 60 ? "warning" : "negative";
}
/** Same thresholds, expressed as a KPI tile tone. */
function kTone(v: number): "success" | "warning" | "danger" {
  return v >= 90 ? "success" : v >= 60 ? "warning" : "danger";
}

function ChartTip({ money }: { money?: boolean }) {
  return (
    <Tooltip
      contentStyle={CHART_TOOLTIP}
      labelStyle={{ fontWeight: 600, color: "var(--text-primary)" }}
      cursor={{ fill: "var(--surface-sunken)", opacity: 0.7 }}
      formatter={(value) => (money ? fmtMoney(Number(value)) : Number(value).toLocaleString())}
    />
  );
}

function Sparkline({ values, className }: { values: number[]; className?: string }) {
  if (values.length < 2) return null;
  const data = values.map((v, i) => ({ i, v }));
  return (
    <div className={cn("h-8 w-full", className)} aria-hidden>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <Area
            type="monotone"
            dataKey="v"
            stroke="var(--chart-1)"
            strokeWidth={1.6}
            fill="var(--chart-1)"
            fillOpacity={0.12}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function DeltaChip({ pct, invert = false }: { pct: number | null; invert?: boolean }) {
  if (pct == null || !isFinite(pct)) {
    return <span className="text-[11px] text-ink-muted">No baseline yet</span>;
  }
  const up = pct >= 0;
  const good = invert ? !up : up;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums",
        good ? "bg-success-bg text-success" : "bg-danger-bg text-danger",
      )}
    >
      {up ? <ArrowUpRight className="h-3 w-3" aria-hidden /> : <ArrowDownRight className="h-3 w-3" aria-hidden />}
      {up ? "+" : ""}{pct.toFixed(1)}%
    </span>
  );
}

const KPI_TONES = {
  primary: "bg-primary/10 text-primary",
  success: "bg-success-bg text-success",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
  violet: "bg-violet-bg text-violet",
} as const;

function Kpi({ label, value, sub, icon: Icon, tone = "primary", spark }: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon?: React.ElementType;
  tone?: keyof typeof KPI_TONES;
  spark?: number[];
}) {
  return (
    <div className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[10.5px] font-semibold uppercase tracking-[0.1em] text-ink-muted">{label}</p>
          <p className="mt-2 font-display text-[1.45rem] font-semibold leading-none tracking-[-0.02em] tabular-nums text-ink">
            {value}
          </p>
        </div>
        {Icon ? (
          <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", KPI_TONES[tone])}>
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        ) : null}
      </div>
      {sub ? <div className="mt-2 text-[11.5px] leading-snug text-ink-muted">{sub}</div> : null}
      {spark && spark.length > 1 ? <Sparkline values={spark} className="mt-2" /> : null}
    </div>
  );
}

function ChartPanel({ title, description, actions, children, className, bodyClassName }: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cn("flex flex-col rounded-xl border border-border bg-surface shadow-xs", className)}>
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h3 className="font-display text-sm font-semibold tracking-[-0.01em] text-ink">{title}</h3>
          {description ? <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </header>
      <div className={cn("flex-1 p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

function ProgressTone({ value, tone }: { value: number; tone: "positive" | "warning" | "negative" }) {
  return (
    <Progress
      value={Math.max(0, Math.min(100, value))}
      aria-label={`${Math.round(value)} percent`}
      className={cn(
        "h-1.5",
        tone === "positive" && "[&_[data-slot=progress-indicator]]:bg-success",
        tone === "warning" && "[&_[data-slot=progress-indicator]]:bg-warning",
        tone === "negative" && "[&_[data-slot=progress-indicator]]:bg-danger",
      )}
    />
  );
}

function StickyTableHead({ children }: { children: React.ReactNode }) {
  return (
    <TableHeader className="sticky top-0 z-10 [&_th]:bg-surface">
      {children}
    </TableHeader>
  );
}

// ── module shell ─────────────────────────────────────────────────────────────
const TAB_META: Record<string, { title: string; description: string }> = {
  attendance: { title: "Attendance", description: "Weekly headcount, check-in precision and service mix." },
  giving: { title: "Giving", description: "Revenue trend, fund allocation and pledge progress." },
  groups: { title: "Groups", description: "Capacity, attendance and care gaps across every group." },
  volunteers: { title: "Volunteers", description: "Staffing fill, reliability and no-show risk." },
  "new-people": { title: "New people", description: "Guest flow from first visit to integration." },
  "data-health": { title: "Data health", description: "Duplicates, missing contact details and this week's celebrations." },
  definitions: { title: "Metric dictionary", description: "The published formula behind every number in this product." },
  board: { title: "Board reports", description: "Natural-language board packs, permission-scoped and audited." },
};

const RAIL_GROUPS: { label: string; items: { key: string; label: string; icon: React.ElementType }[] }[] = [
  {
    label: "Congregation",
    items: [
      { key: "attendance", label: "Attendance", icon: CalendarDays },
      { key: "giving", label: "Giving", icon: Coins },
      { key: "groups", label: "Groups", icon: UsersRound },
      { key: "volunteers", label: "Volunteers", icon: HeartHandshake },
      { key: "new-people", label: "New people", icon: UserPlus },
    ],
  },
  {
    label: "Operations",
    items: [{ key: "data-health", label: "Data health", icon: ShieldCheck }],
  },
  {
    label: "Board & trust",
    items: [
      { key: "board", label: "Board reports", icon: Sparkles },
      { key: "definitions", label: "Metric dictionary", icon: BookOpen },
    ],
  },
];
const RAIL_FLAT = RAIL_GROUPS.flatMap((g) => g.items);

/** Client mirror of canSeeAggregateGiving() — never show a tab the API will deny. */
function canSeeGivingAggregates(user: SessionUser) {
  return (user.moduleAccess?.giving ?? 0) >= 3
    || (user.moduleAccess?.accounting ?? 0) >= 2
    || user.roleKeys.includes("pastor");
}

export default function ReportsModule({ user }: ModuleProps) {
  const givingAccess = canSeeGivingAggregates(user);
  const [tab, setTab] = useState("attendance");
  useEffect(() => { if (!givingAccess && tab === "giving") setTab("attendance"); }, [givingAccess, tab]);
  const [periods, setPeriods] = useState<Record<string, PeriodValue>>(DEFAULT_PERIOD);
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailTo, setEmailTo] = useState("");
  const [sending, setSending] = useState(false);

  const period = periodFor(tab, periods[tab] ?? "12w");
  const showPeriod = PERIOD_TABS.has(tab);
  const exportable = EXPORTABLE_TABS.has(tab);
  const meta = TAB_META[tab] ?? TAB_META.attendance;
  const pulseQ = useApiQuery<ThisWeekReport>(["reports", "this-week"], "/reports/this-week");

  function download(format: "xlsx" | "csv") {
    const qs = new URLSearchParams({ format });
    const param = periodQuery(tab, period);
    if (param) qs.set(param[0], param[1]);
    window.open(`/api/v1/reports/export/${tab}?${qs.toString()}`, "_blank");
  }

  async function sendReport() {
    setSending(true);
    try {
      const param = periodQuery(tab, period);
      const body: Record<string, string> = { kind: tab, to: emailTo };
      if (param) body[param[0]] = param[1];
      await api.post("/reports/deliver", body);
      toast.success(`Report emailed to ${emailTo}.`);
      setEmailOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the report.");
    } finally {
      setSending(false);
    }
  }

  const tw = pulseQ.data;
  const attDelta =
    tw && tw.attendanceLastWeek > 0
      ? ((tw.attendanceThisWeek - tw.attendanceLastWeek) / tw.attendanceLastWeek) * 100
      : null;
  const budgetPct =
    tw?.givingBudgetCents ? Math.round((tw.givingMtdCents / tw.givingBudgetCents) * 100) : null;
  const staffPct =
    tw && tw.upcomingSunday.volunteersNeeded > 0
      ? Math.round((tw.upcomingSunday.volunteersConfirmed / tw.upcomingSunday.volunteersNeeded) * 100)
      : null;

  const pulses = tw
    ? [
        {
          key: "attendance", label: "Latest Sunday", icon: CalendarDays, tone: "text-primary",
          value: tw.attendanceThisWeek.toLocaleString(),
          sub: attDelta == null ? "No previous week" : `${attDelta >= 0 ? "+" : ""}${attDelta.toFixed(1)}% vs last week`,
        },
        ...(givingAccess && tw.givingVisible !== false ? [{
          key: "giving", label: "Giving MTD", icon: Coins, tone: "text-success",
          value: fmtMoney(tw.givingMtdCents),
          sub: budgetPct != null ? `${budgetPct}% of monthly budget` : `vs ${fmtMoney(tw.givingLastMonthCents)} last month`,
        }] : []),
        {
          key: "new-people", label: "Follow-ups due", icon: UserPlus, tone: "text-warning",
          value: tw.followUpsPending.toLocaleString(),
          sub: "first-time guests this week",
        },
        {
          key: "volunteers", label: "Sunday staffing", icon: HeartHandshake, tone: "text-violet",
          value: `${tw.upcomingSunday.volunteersConfirmed}/${tw.upcomingSunday.volunteersNeeded}`,
          sub: staffPct == null ? "No positions planned" : `${staffPct}% confirmed`,
        },
        {
          key: "new-people", label: "New people · 30d", icon: UsersRound, tone: "text-primary",
          value: tw.newPeople30.count.toLocaleString(),
          sub: "first visit in the last month",
        },
      ]
    : [];

  return (
    <div className="flex min-h-0 flex-col gap-5">
      {/* Hero — module identity + live pulse */}
      <header className="relative overflow-hidden rounded-[1.75rem] border border-border bg-surface shadow-xs">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "radial-gradient(120% 160% at 0% 0%, rgba(47,91,224,0.10), transparent 55%), radial-gradient(90% 130% at 100% 0%, rgba(124,58,237,0.09), transparent 60%)",
          }}
        />
        <div className="relative flex flex-col gap-5 px-5 py-5 sm:px-6 sm:py-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">
                <BarChart3 className="h-3 w-3" aria-hidden /> Insight
              </span>
              <h1 className="mt-3 font-display text-[1.9rem] font-semibold leading-none tracking-[-0.02em] text-ink">
                Reports &amp; analytics
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-secondary">
                Board-ready numbers, defined once and computed everywhere — every figure has a published formula.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 gap-2"
                onClick={() => setTab("board")}
              >
                <Sparkles className="h-4 w-4" aria-hidden /> Board packs
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm" className="h-10 gap-2" disabled={!exportable}>
                    <Download className="h-4 w-4" aria-hidden /> Export
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuLabel className="text-xs">{meta.title}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => download("xlsx")} disabled={!exportable}>
                    <FileSpreadsheet className="h-4 w-4" aria-hidden /> Excel workbook
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => download("csv")} disabled={!exportable}>
                    <FileSpreadsheet className="h-4 w-4" aria-hidden /> CSV files
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                type="button"
                size="sm"
                className="h-10 gap-2"
                disabled={!exportable}
                onClick={() => setEmailOpen(true)}
              >
                <Mail className="h-4 w-4" aria-hidden /> Email report
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
            {pulses.length
              ? pulses.map((p) => {
                  const Icon = p.icon;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setTab(p.key)}
                      className="group rounded-xl border border-border bg-surface/85 px-3.5 py-2.5 text-left backdrop-blur transition-colors hover:border-border-strong hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                        <Icon className={cn("h-3 w-3", p.tone)} aria-hidden />
                        <span className="truncate">{p.label}</span>
                      </span>
                      <span className="mt-1 block font-display text-lg font-semibold tabular-nums leading-tight text-ink">
                        {p.value}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-ink-muted" title={p.sub}>{p.sub}</span>
                    </button>
                  );
                })
              : Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-[74px] animate-pulse rounded-xl border border-border bg-surface/70" aria-hidden />
                ))}
          </div>
        </div>
      </header>

      <div className="flex min-h-0 items-start gap-5">
        {/* Section rail (desktop) */}
        <aside className="sticky top-20 hidden w-56 shrink-0 xl:block">
          <nav aria-label="Report sections" className="rounded-2xl border border-border bg-surface p-1.5 shadow-xs">
            {RAIL_GROUPS.map((group) => (
              <div key={group.label} className="py-1 first:pt-0 last:pb-0">
                <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
                  {group.label}
                </p>
                <ul className="space-y-0.5">
                  {group.items.filter((item) => givingAccess || item.key !== "giving").map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.key;
                    return (
                      <li key={item.key}>
                        <button
                          type="button"
                          onClick={() => setTab(item.key)}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
                            active
                              ? "bg-primary font-medium text-primary-foreground shadow-xs"
                              : "text-ink-secondary hover:bg-surface-sunken hover:text-ink",
                          )}
                        >
                          <Icon className="h-4 w-4 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        <div className="min-w-0 flex-1">
          {/* Section chips (mobile / tablet) */}
          <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1 xl:hidden" role="group" aria-label="Report sections">
            {RAIL_FLAT.filter((item) => givingAccess || item.key !== "giving").map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setTab(item.key)}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "border border-border bg-surface text-ink-secondary hover:border-border-strong hover:text-ink",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden /> {item.label}
                </button>
              );
            })}
          </div>

          <Tabs value={tab} onValueChange={setTab} className="min-h-0">
            <TabsList aria-label="Report sections" className="sr-only">
              <TabsTrigger value="attendance">Attendance</TabsTrigger>
              {givingAccess ? <TabsTrigger value="giving">Giving</TabsTrigger> : null}
              <TabsTrigger value="groups">Groups</TabsTrigger>
              <TabsTrigger value="volunteers">Volunteers</TabsTrigger>
              <TabsTrigger value="new-people">New people</TabsTrigger>
              <TabsTrigger value="data-health">Data health</TabsTrigger>
              <TabsTrigger value="definitions">Definitions</TabsTrigger>
              <TabsTrigger value="board">Board reports</TabsTrigger>
            </TabsList>

            {/* Report bar — title, period, export shortcut */}
            <div className="sticky top-20 z-30 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface/95 px-4 py-3 shadow-xs backdrop-blur">
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold tracking-[-0.01em] text-ink">{meta.title}</h2>
                <p className="mt-0.5 text-xs leading-snug text-ink-muted">{meta.description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {showPeriod ? (
                  <Select
                    value={period.value}
                    onValueChange={(v) => setPeriods((prev) => ({ ...prev, [tab]: v as PeriodValue }))}
                  >
                    <SelectTrigger className="h-9 w-[9.5rem] gap-2 rounded-full text-xs" aria-label="Reporting period">
                      <CalendarDays className="h-3.5 w-3.5 text-ink-muted" aria-hidden />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end">
                      {(Object.keys(PERIOD_OPTIONS) as PeriodValue[]).map((value) => (
                        <SelectItem key={value} value={value} className="text-xs">
                          {PERIOD_OPTIONS[value].label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Badge variant="outline" className="h-9 gap-1.5 rounded-full px-3 text-[11px] font-medium text-ink-muted">
                    <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden /> Live operational data
                  </Badge>
                )}
                {exportable ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-9 gap-1.5 rounded-full px-3 text-xs"
                    onClick={() => download("xlsx")}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden /> Excel
                  </Button>
                ) : null}
              </div>
            </div>

            <TabsContent value="attendance" className="mt-4 outline-none">
              <AttendanceTab period={period} />
            </TabsContent>
            {givingAccess ? (
              <TabsContent value="giving" className="mt-4 outline-none">
                <GivingTab period={period} />
              </TabsContent>
            ) : null}
            <TabsContent value="groups" className="mt-4 outline-none">
              <GroupsTab />
            </TabsContent>
            <TabsContent value="volunteers" className="mt-4 outline-none">
              <VolunteersTab />
            </TabsContent>
            <TabsContent value="new-people" className="mt-4 outline-none">
              <NewPeopleTab period={period} />
            </TabsContent>
            <TabsContent value="data-health" className="mt-4 outline-none">
              <DataHealthTab />
            </TabsContent>
            <TabsContent value="definitions" className="mt-4 outline-none">
              <DefinitionsTab />
            </TabsContent>
            <TabsContent value="board" className="mt-4 outline-none">
              <BoardReportsTab user={user} />
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <Dialog open={emailOpen} onOpenChange={setEmailOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Email this report</DialogTitle>
            <DialogDescription>
              We&apos;ll attach the current {meta.title.toLowerCase()} report as an Excel workbook. Recipients need no
              ChurchOS sign-in.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="report-to">Recipient email</Label>
            <Input
              id="report-to"
              type="email"
              value={emailTo}
              onChange={(e) => setEmailTo(e.target.value)}
              placeholder="board@example.com"
              autoFocus
            />
            {showPeriod ? (
              <p className="text-[11px] text-ink-muted">Period: {period.label.toLowerCase()}.</p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEmailOpen(false)}>Cancel</Button>
            <Button
              type="button"
              disabled={sending || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo)}
              onClick={() => void sendReport()}
            >
              {sending ? <Download className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
              {sending ? "Sending…" : "Send report"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Attendance ───────────────────────────────────────────────────────────────
function AttendanceTab({ period }: { period: PeriodCfg }) {
  const q = useApiQuery<AttendanceReport>(
    ["reports", "attendance", period.value],
    `/reports/attendance?weeks=${period.weeks}`,
  );
  if (q.isLoading) return <LoadingBlock label="Crunching attendance…" />;
  if (q.error) return <ErrorBlock error={q.error} />;
  const series = q.data?.series ?? [];
  const byService = q.data?.byCampusByService ?? [];

  const recent = series.slice(Math.floor(series.length / 2));
  const prior = series.slice(0, Math.floor(series.length / 2));
  const avgRecent = avg(recent.map((s) => s.headcount));
  const avgPrior = avg(prior.map((s) => s.headcount));
  const delta = avgPrior ? ((avgRecent - avgPrior) / avgPrior) * 100 : null;
  const peak = series.reduce<AttendancePoint | null>(
    (best, s) => (!best || s.headcount > best.headcount ? s : best),
    null,
  );
  const avgHead = avg(series.map((s) => s.headcount));
  const kioskPct = avgHead ? Math.round((avg(series.map((s) => s.checkedIn)) / avgHead) * 100) : 0;
  const avgUnique = avg(series.map((s) => s.uniqueAdults + s.uniqueKids));
  const chartData = series.map((s) => ({
    label: s.label,
    headcount: s.headcount,
    checkedIn: s.checkedIn,
  }));

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Avg headcount"
          value={Math.round(avgRecent).toLocaleString()}
          sub={<span className="flex items-center gap-1.5"><DeltaChip pct={delta} /> <span>vs previous weeks</span></span>}
          icon={BarChart3}
          spark={series.map((s) => s.headcount)}
        />
        <Kpi
          label="Peak week"
          value={(peak?.headcount ?? 0).toLocaleString()}
          sub={peak ? `Week of ${peak.label}` : "No attendance yet"}
          icon={ArrowUpRight}
          tone="violet"
        />
        <Kpi
          label="Kiosk check-in rate"
          value={`${kioskPct}%`}
          sub="checked in vs counted headcount"
          icon={CheckCircle2}
          tone={kioskPct >= 60 ? "success" : "warning"}
        />
        <Kpi
          label="Avg unique people"
          value={Math.round(avgUnique).toLocaleString()}
          sub="distinct adults and kids per week"
          icon={UsersRound}
          tone="primary"
          spark={series.map((s) => s.uniqueAdults + s.uniqueKids)}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <ChartPanel
          title="Weekly headcount vs checked-in"
          description="Headcount is everyone counted in the room; checked-in is kiosk precision."
          className="lg:col-span-3"
        >
          {chartData.length ? (
            <ResponsiveContainer width="100%" height={270}>
              <ComposedChart data={chartData} margin={{ top: 6, right: 6, bottom: 0, left: -8 }}>
                <defs>
                  <linearGradient id="headFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={CHART_TICK} tickLine={false} axisLine={false} minTickGap={16} />
                <YAxis tick={CHART_TICK} tickLine={false} axisLine={false} width={34} allowDecimals={false} />
                <ChartTip />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} iconType="circle" iconSize={7} />
                <Area
                  type="monotone"
                  dataKey="headcount"
                  name="Headcount"
                  stroke="var(--chart-1)"
                  strokeWidth={2}
                  fill="url(#headFill)"
                />
                <Line
                  type="monotone"
                  dataKey="checkedIn"
                  name="Checked in"
                  stroke="var(--chart-4)"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          ) : <EmptyState title="No services in this period" description="Attendance appears once services are recorded." />}
        </ChartPanel>

        <ChartPanel
          title="Average by service"
          description="Recurring services over the selected period."
          className="lg:col-span-2"
        >
          {byService.length ? (
            <ResponsiveContainer width="100%" height={270}>
              <BarChart data={byService} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" />
                <XAxis type="number" tick={CHART_TICK} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis type="category" dataKey="name" tick={CHART_TICK} tickLine={false} axisLine={false} width={110} />
                <ChartTip />
                <Bar dataKey="avgHeadcount" name="Avg headcount" fill="var(--chart-2)" radius={[0, 4, 4, 0]} barSize={14} />
              </BarChart>
            </ResponsiveContainer>
          ) : <EmptyState title="No service breakdown" />}
        </ChartPanel>
      </div>

      <ChartPanel title="Weekly detail" description="Export-ready rows behind the chart." bodyClassName="p-0">
        {series.length ? (
          <div className="max-h-80 overflow-auto scroll-slim">
            <Table>
              <StickyTableHead>
                <TableRow>
                  <TableHead>Week</TableHead>
                  <TableHead className="text-right">Headcount</TableHead>
                  <TableHead className="text-right">Checked in</TableHead>
                  <TableHead className="text-right">Adults</TableHead>
                  <TableHead className="text-right">Kids</TableHead>
                </TableRow>
              </StickyTableHead>
              <TableBody>
                {[...series].reverse().map((s) => (
                  <TableRow key={s.weekStart}>
                    <TableCell className="font-medium">{s.label}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.headcount.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.checkedIn.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.uniqueAdults.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{s.uniqueKids.toLocaleString()}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : <div className="p-4"><EmptyState title="Nothing to show yet" /></div>}
      </ChartPanel>
    </div>
  );
}

// ── Giving ───────────────────────────────────────────────────────────────────
function GivingTab({ period }: { period: PeriodCfg }) {
  const q = useApiQuery<GivingReport>(
    ["reports", "giving", period.value],
    `/reports/giving?months=${period.months}`,
  );
  if (q.isLoading) return <LoadingBlock label="Totaling giving…" />;
  if (q.error) return <ErrorBlock error={q.error} />;
  const d = q.data!;
  const ytdDelta = d.ytdLastYearCents ? ((d.ytdCents - d.ytdLastYearCents) / d.ytdLastYearCents) * 100 : null;

  const chartData = d.series.map((s, i, arr) => ({
    label: s.label,
    totalCents: s.totalCents,
    avg3: Math.round(avg(arr.slice(Math.max(0, i - 2), i + 1).map((x) => x.totalCents))),
  }));

  const fundTotals = (() => {
    const totals = new Map<string, number>();
    for (const s of d.series) for (const f of s.byFund) totals.set(f.fund, (totals.get(f.fund) ?? 0) + f.amountCents);
    const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    const head = sorted.slice(0, 5).map(([name, value]) => ({ name, value }));
    const rest = sorted.slice(5).reduce((a, [, v]) => a + v, 0);
    if (rest > 0) head.push({ name: "Other funds", value: rest });
    return head;
  })();
  const fundTotal = fundTotals.reduce((a, f) => a + f.value, 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi
          label="Giving YTD"
          value={fmtMoney(d.ytdCents)}
          sub={<span className="flex items-center gap-1.5"><DeltaChip pct={ytdDelta} /> <span>vs same period last year</span></span>}
          icon={Coins}
          tone="success"
          spark={d.series.map((s) => s.totalCents)}
        />
        <Kpi label="Last year YTD" value={fmtMoney(d.ytdLastYearCents)} sub="same calendar period" icon={CalendarDays} tone="primary" />
        <Kpi label="Avg weekly" value={fmtMoney(d.avgWeeklyCents)} sub="week-normalized YTD pace" icon={BarChart3} tone="violet" />
        <Kpi
          label="Top fund"
          value={d.topFunds[0]?.fund ?? "—"}
          sub={d.topFunds[0] ? `${fmtMoney(d.topFunds[0].totalCents)} received` : "No fund splits yet"}
          icon={Sparkles}
          tone="warning"
        />
      </div>

      <ChartPanel
        title="Monthly giving"
        description={`${period.label} · three-month rolling average for trend.`}
      >
        {chartData.length ? (
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={chartData} margin={{ top: 6, right: 6, bottom: 0, left: 2 }}>
              <defs>
                <linearGradient id="givingFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--chart-4)" stopOpacity={0.30} />
                  <stop offset="100%" stopColor="var(--chart-4)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
              <XAxis dataKey="label" tick={CHART_TICK} tickLine={false} axisLine={false} minTickGap={12} />
              <YAxis tick={CHART_TICK} tickLine={false} axisLine={false} width={58} tickFormatter={(v) => kMoney(Number(v))} />
              <ChartTip money />
              <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} iconType="circle" iconSize={7} />
              <Area
                type="monotone"
                dataKey="totalCents"
                name="Given"
                stroke="var(--chart-4)"
                strokeWidth={2}
                fill="url(#givingFill)"
              />
              <Line
                type="monotone"
                dataKey="avg3"
                name="3-month average"
                stroke="var(--chart-5)"
                strokeWidth={1.8}
                strokeDasharray="4 4"
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        ) : <EmptyState title="No posted giving in this period" />}
      </ChartPanel>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartPanel title="Fund mix" description="Where giving landed across the period." >
          {fundTotals.length ? (
            <div className="flex flex-col items-center gap-4 sm:flex-row">
              <div className="h-[200px] w-full max-w-[200px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={fundTotals}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={56}
                      outerRadius={86}
                      paddingAngle={2}
                      stroke="var(--surface)"
                      strokeWidth={2}
                      isAnimationActive={false}
                    >
                      {fundTotals.map((f, i) => (
                        <Cell key={f.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <ChartTip money />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="min-w-0 flex-1 space-y-2">
                {fundTotals.map((f, i) => (
                  <li key={f.name} className="flex items-center gap-2 text-xs">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ background: CHART_COLORS[i % CHART_COLORS.length] }}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate text-ink-secondary" title={f.name}>{f.name}</span>
                    <span className="shrink-0 tabular-nums text-ink-muted">
                      {fundTotal ? Math.round((f.value / fundTotal) * 100) : 0}%
                    </span>
                    <span className="w-20 shrink-0 text-right font-medium tabular-nums text-ink">{fmtMoney(f.value)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : <EmptyState title="No fund splits yet" />}
        </ChartPanel>

        <ChartPanel title="Top funds YTD" description="Received across the calendar year to date.">
          {d.topFunds.length ? (
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={d.topFunds} layout="vertical" margin={{ top: 0, right: 18, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" />
                <XAxis type="number" tick={CHART_TICK} tickLine={false} axisLine={false} tickFormatter={(v) => kMoney(Number(v))} />
                <YAxis type="category" dataKey="fund" tick={CHART_TICK} tickLine={false} axisLine={false} width={110} />
                <ChartTip money />
                <Bar dataKey="totalCents" name="Received" fill="var(--chart-1)" radius={[0, 4, 4, 0]} barSize={16} />
              </BarChart>
            </ResponsiveContainer>
          ) : <EmptyState title="No fund splits yet" />}
        </ChartPanel>
      </div>

      <ChartPanel title="Pledge progress" description="Received versus pledged per campaign, with what is still outstanding.">
        {d.pledgeProgress.length ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {d.pledgeProgress.map((p) => {
              const remaining = Math.max(0, p.pledgedCents - p.receivedCents);
              return (
                <div key={p.campaign} className="rounded-lg border border-border bg-surface-sunken/40 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium text-ink" title={p.campaign}>{p.campaign}</span>
                    <Badge
                      variant="outline"
                      className={cn(
                        "shrink-0 border-transparent text-[10px] font-semibold tabular-nums",
                        p.pct >= 100 ? "bg-success-bg text-success" : p.pct >= 60 ? "bg-warning-bg text-warning" : "bg-danger-bg text-danger",
                      )}
                    >
                      {p.pct}%
                    </Badge>
                  </div>
                  <div className="mt-2">
                    <ProgressTone value={p.pct} tone={p.pct >= 100 ? "positive" : p.pct >= 60 ? "warning" : "negative"} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] tabular-nums text-ink-muted">
                    <span>{fmtMoney(p.receivedCents)} of {fmtMoney(p.pledgedCents)}</span>
                    <span>{remaining > 0 ? `${fmtMoney(remaining)} outstanding` : "Fully received"}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <EmptyState title="No active pledge campaigns" />}
      </ChartPanel>
    </div>
  );
}

// ── Groups ───────────────────────────────────────────────────────────────────
type GroupSort = "name" | "members" | "fill" | "attendance" | "absentees";

function GroupsTab() {
  const q = useApiQuery<GroupsReport>(["reports", "groups"], "/reports/groups");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<GroupSort>("name");

  const rows = useMemo(() => {
    const all = q.data?.groups ?? [];
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? all.filter((g) => g.name.toLowerCase().includes(needle) || (g.leader ?? "").toLowerCase().includes(needle))
      : all;
    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortKey) {
        case "members": return b.memberCount - a.memberCount;
        case "fill": return (b.fillRate ?? -1) - (a.fillRate ?? -1);
        case "attendance": return b.avgAttendance - a.avgAttendance;
        case "absentees": return b.absenteeCount - a.absenteeCount;
        default: return a.name.localeCompare(b.name);
      }
    });
    return sorted;
  }, [q.data, query, sortKey]);

  if (q.isLoading) return <LoadingBlock label="Loading group health…" />;
  if (q.error) return <ErrorBlock error={q.error} />;
  const d = q.data!;
  const withCapacity = d.groups.filter((g) => g.capacity);
  const avgFill = withCapacity.length
    ? Math.round(withCapacity.reduce((a, g) => a + (g.fillRate ?? 0), 0) / withCapacity.length)
    : 0;

  const distribution = [
    { label: "No capacity", count: d.groups.filter((g) => !g.capacity).length, fill: "var(--chart-5)" },
    { label: "< 50%", count: d.groups.filter((g) => g.fillRate != null && g.fillRate < 50).length, fill: "var(--chart-2)" },
    { label: "50–74%", count: d.groups.filter((g) => g.fillRate != null && g.fillRate >= 50 && g.fillRate < 75).length, fill: "var(--chart-3)" },
    { label: "75–89%", count: d.groups.filter((g) => g.fillRate != null && g.fillRate >= 75 && g.fillRate < 90).length, fill: "var(--chart-1)" },
    { label: "90%+", count: d.groups.filter((g) => g.fillRate != null && g.fillRate >= 90).length, fill: "var(--chart-4)" },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Active groups" value={d.groups.length} sub={`${withCapacity.length} have a capacity set`} icon={UsersRound} />
        <Kpi label="Avg fill rate" value={`${avgFill}%`} sub="across groups with capacity" icon={BarChart3} tone={kTone(avgFill)} />
        <Kpi
          label="Join requests"
          value={d.joinRequestsPending}
          sub="pending approval"
          icon={UserPlus}
          tone={d.joinRequestsPending ? "warning" : "success"}
        />
        <Kpi
          label="Leaderless groups"
          value={d.leaderless.length}
          sub={d.leaderless.length ? "need an accountable leader" : "every group has a leader"}
          icon={HeartHandshake}
          tone={d.leaderless.length ? "danger" : "success"}
        />
      </div>

      {d.leaderless.length ? (
        <Alert className="border-warning/40 bg-warning-bg/60">
          <AlertTitle className="text-sm text-ink">Groups without a leader</AlertTitle>
          <AlertDescription className="text-ink-secondary">
            {d.leaderless.join(", ")} — every group needs an accountable leader for care and attendance.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-5">
        <ChartPanel
          title="Capacity distribution"
          description="How full groups are against the capacity they set."
          className="lg:col-span-2"
        >
          {d.groups.length ? (
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={distribution} margin={{ top: 6, right: 6, bottom: 0, left: -18 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={CHART_TICK} tickLine={false} axisLine={false} interval={0} />
                <YAxis tick={CHART_TICK} tickLine={false} axisLine={false} allowDecimals={false} width={30} />
                <ChartTip />
                <Bar dataKey="count" name="Groups" radius={[4, 4, 0, 0]} maxBarSize={44}>
                  {distribution.map((b) => <Cell key={b.label} fill={b.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          ) : <EmptyState title="No groups yet" />}
        </ChartPanel>

        <ChartPanel
          title="Avg attendance by group"
          description="Last six meetings for the largest groups."
          className="lg:col-span-3"
        >
          {d.groups.length ? (
            <ResponsiveContainer width="100%" height={250}>
              <BarChart data={d.groups.slice(0, 10)} margin={{ top: 6, right: 6, bottom: 0, left: -18 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="name" tick={CHART_TICK} tickLine={false} axisLine={false} interval={0} angle={-24} textAnchor="end" height={58} />
                <YAxis tick={CHART_TICK} tickLine={false} axisLine={false} allowDecimals={false} width={30} />
                <ChartTip />
                <Bar dataKey="avgAttendance" name="Avg attendance" fill="var(--chart-1)" radius={[4, 4, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          ) : <EmptyState title="No groups yet" />}
        </ChartPanel>
      </div>

      <ChartPanel
        title="All groups"
        description={`${rows.length} of ${d.groups.length} groups shown.`}
        bodyClassName="p-0"
        actions={
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a group…"
                aria-label="Filter groups"
                className="h-8 w-40 rounded-full pl-8 text-xs"
              />
            </div>
            <Select value={sortKey} onValueChange={(v) => setSortKey(v as GroupSort)}>
              <SelectTrigger className="h-8 w-[8.5rem] rounded-full text-xs" aria-label="Sort groups">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="members">Members</SelectItem>
                <SelectItem value="fill">Fill rate</SelectItem>
                <SelectItem value="attendance">Attendance</SelectItem>
                <SelectItem value="absentees">Absentees</SelectItem>
              </SelectContent>
            </Select>
          </div>
        }
      >
        {rows.length ? (
          <div className="max-h-96 overflow-auto scroll-slim">
            <Table>
              <StickyTableHead>
                <TableRow>
                  <TableHead>Group</TableHead>
                  <TableHead>Leader</TableHead>
                  <TableHead className="text-right">Members</TableHead>
                  <TableHead>Fill rate</TableHead>
                  <TableHead className="text-right">Avg attend.</TableHead>
                  <TableHead className="text-right">Absentees</TableHead>
                </TableRow>
              </StickyTableHead>
              <TableBody>
                {rows.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell className="font-medium">{g.name}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {g.leader ?? <span className="text-warning">No leader</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{g.memberCount}{g.capacity ? ` / ${g.capacity}` : ""}</TableCell>
                    <TableCell>
                      {g.fillRate != null ? (
                        <span className="flex min-w-28 items-center gap-2">
                          <ProgressTone value={g.fillRate} tone={pctTone(g.fillRate)} />
                          <span className="w-9 text-right text-xs tabular-nums">{g.fillRate}%</span>
                        </span>
                      ) : <span className="text-xs text-ink-muted">—</span>}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{g.avgAttendance}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", g.absenteeCount > 0 && "font-semibold text-warning")}>
                      {g.absenteeCount}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : (
          <div className="p-4">
            <EmptyState
              title={query ? "No groups match" : "No groups yet"}
              description={query ? "Try a different name or leader." : "Create groups to see capacity and attendance here."}
            />
          </div>
        )}
      </ChartPanel>
    </div>
  );
}

// ── Volunteers ───────────────────────────────────────────────────────────────
function VolunteersTab() {
  const q = useApiQuery<VolunteersReport>(["reports", "volunteers"], "/reports/volunteers");
  if (q.isLoading) return <LoadingBlock label="Loading volunteer stats…" />;
  if (q.error) return <ErrorBlock error={q.error} />;
  const d = q.data!;
  const totalNeeded = d.needsByRole.reduce((a, r) => a + r.needed, 0);
  const totalConfirmed = d.needsByRole.reduce((a, r) => a + r.confirmed, 0);
  const roleData = d.needsByRole.map((r) => ({
    role: r.role,
    Confirmed: r.confirmed,
    Open: Math.max(0, r.needed - r.confirmed),
  }));
  const watchlist = d.health.filter((h) => h.reliability < 90);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Fill rate · 4 weeks" value={`${d.fillRateNext4}%`} sub="confirmed positions" icon={HeartHandshake} tone={kTone(d.fillRateNext4)} />
        <Kpi
          label="No-show rate · 90d"
          value={`${d.noShowRate90}%`}
          sub={d.noShowRate90 > 5 ? "above the 5% guardrail" : "within the 5% guardrail"}
          icon={ArrowDownRight}
          tone={d.noShowRate90 > 5 ? "danger" : d.noShowRate90 > 0 ? "warning" : "success"}
        />
        <Kpi
          label="Next Sunday"
          value={`${totalConfirmed} / ${totalNeeded}`}
          sub="confirmed / needed positions"
          icon={CheckCircle2}
          tone={totalConfirmed >= totalNeeded ? "success" : "warning"}
        />
        <Kpi
          label="Watchlist"
          value={d.health.filter((h) => h.reliability < 80).length}
          sub="volunteers under 80% reliability"
          icon={ShieldCheck}
          tone="violet"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <ChartPanel
          title="Next Sunday by role"
          description="Confirmed volunteers versus still-open positions."
          className="lg:col-span-3"
        >
          {roleData.length ? (
            <ResponsiveContainer width="100%" height={280}>
              <BarChart data={roleData} layout="vertical" margin={{ top: 0, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border)" />
                <XAxis type="number" tick={CHART_TICK} tickLine={false} axisLine={false} allowDecimals={false} />
                <YAxis type="category" dataKey="role" tick={CHART_TICK} tickLine={false} axisLine={false} width={100} />
                <ChartTip />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} iconType="circle" iconSize={7} />
                <Bar dataKey="Confirmed" stackId="staff" fill="var(--chart-4)" radius={[0, 0, 0, 0]} barSize={16} />
                <Bar dataKey="Open" stackId="staff" fill="var(--chart-3)" radius={[0, 4, 4, 0]} barSize={16} />
              </BarChart>
            </ResponsiveContainer>
          ) : <EmptyState title="No assignments scheduled for next Sunday" />}
        </ChartPanel>

        <ChartPanel title="Staffing needs" description="Confirmed versus needed for next Sunday." className="lg:col-span-2">
          {d.needsByRole.length ? (
            <ul className="max-h-[280px] space-y-3 overflow-y-auto scroll-slim pr-1">
              {d.needsByRole.map((r) => {
                const pct = r.needed ? Math.round((r.confirmed / r.needed) * 100) : 100;
                return (
                  <li key={r.role} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="truncate font-medium text-ink">{r.role}</span>
                      <span className="shrink-0 tabular-nums text-ink-muted">{r.confirmed}/{r.needed}</span>
                    </div>
                    <ProgressTone value={pct} tone={pctTone(pct)} />
                  </li>
                );
              })}
            </ul>
          ) : <EmptyState title="Nothing needed yet" description="Add positions to next Sunday's plan." />}
        </ChartPanel>
      </div>

      <ChartPanel
        title="Reliability watchlist"
        description="Lowest reliability first — served ÷ (served + no-shows) over 90 days."
        bodyClassName="p-0"
        actions={<Badge variant="outline" className="text-[10px] text-ink-muted">{watchlist.length} to watch</Badge>}
      >
        {d.health.length ? (
          <div className="max-h-80 overflow-auto scroll-slim">
            <Table>
              <StickyTableHead>
                <TableRow>
                  <TableHead>Volunteer</TableHead>
                  <TableHead className="text-right">Served</TableHead>
                  <TableHead className="text-right">Declined</TableHead>
                  <TableHead className="text-right">No-shows</TableHead>
                  <TableHead>Reliability</TableHead>
                </TableRow>
              </StickyTableHead>
              <TableBody>
                {d.health.map((h) => (
                  <TableRow key={h.name}>
                    <TableCell className="font-medium">{h.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{h.served90}</TableCell>
                    <TableCell className="text-right tabular-nums">{h.declined}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", h.noShows > 0 && "font-semibold text-danger")}>{h.noShows}</TableCell>
                    <TableCell>
                      <span className="flex min-w-28 items-center gap-2">
                        <ProgressTone value={h.reliability} tone={pctTone(h.reliability)} />
                        <span
                          className={cn(
                            "w-9 text-right text-xs font-semibold tabular-nums",
                            h.reliability >= 90 ? "text-success" : h.reliability >= 60 ? "text-warning" : "text-danger",
                          )}
                        >
                          {h.reliability}%
                        </span>
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : <div className="p-4"><EmptyState title="No serving history" /></div>}
      </ChartPanel>
    </div>
  );
}

// ── New people ───────────────────────────────────────────────────────────────
function NewPeopleTab({ period }: { period: PeriodCfg }) {
  const q = useApiQuery<NewPeopleReport>(
    ["reports", "new-people", period.value],
    `/reports/new-people?days=${period.days}`,
  );
  if (q.isLoading) return <LoadingBlock label="Loading new people…" />;
  if (q.error) return <ErrorBlock error={q.error} />;
  const d = q.data!;
  const inGroupCount = d.firstTime.filter((f) => f.inGroup).length;
  const inGroupPct = d.firstTime.length ? Math.round((inGroupCount / d.firstTime.length) * 100) : 0;
  const followUpsPending = d.firstTime.filter((f) => f.followUpStatus !== "completed").length;

  const funnel = [
    { label: "First-time guests", value: d.firstTime.length, pct: 100, tone: "var(--chart-1)" },
    { label: "Connected to a group", value: inGroupCount, pct: inGroupPct, tone: "var(--chart-4)" },
    {
      label: "Integrating (attender / member)",
      value: d.guestsToIntegrating,
      pct: d.firstTime.length ? Math.min(100, Math.round((d.guestsToIntegrating / d.firstTime.length) * 100)) : 0,
      tone: "var(--chart-5)",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="First-time guests" value={d.firstTime.length} sub={period.label.toLowerCase()} icon={UserPlus} tone="primary" />
        <Kpi label="In a group" value={`${inGroupPct}%`} sub={`${inGroupCount} of ${d.firstTime.length} guests`} icon={UsersRound} tone={inGroupPct >= 50 ? "success" : "warning"} />
        <Kpi
          label="Follow-ups pending"
          value={followUpsPending}
          sub={followUpsPending ? "first-visit workflow not complete" : "every guest followed up"}
          icon={Mail}
          tone={followUpsPending ? "warning" : "success"}
        />
        <Kpi label="Stage moves" value={d.movedStages.length} sub="lifecycle changes in the period" icon={ArrowRight} tone="violet" />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <ChartPanel
          title="Guest journey"
          description="From first visit to belonging — percent of guests reaching each step."
          className="lg:col-span-2"
        >
          <div className="space-y-4 pt-1">
            {funnel.map((f) => (
              <div key={f.label}>
                <div className="mb-1.5 flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-ink-secondary">{f.label}</span>
                  <span className="text-xs tabular-nums text-ink-muted">
                    <span className="font-display text-sm font-semibold text-ink">{f.value}</span> · {f.pct}%
                  </span>
                </div>
                <div className="h-8 overflow-hidden rounded-lg bg-surface-sunken">
                  <div
                    className="flex h-full items-center rounded-lg px-2 text-[10px] font-semibold text-white/90"
                    style={{ width: `${Math.max(6, f.pct)}%`, background: f.tone }}
                  >
                    {f.pct}%
                  </div>
                </div>
              </div>
            ))}
          </div>
        </ChartPanel>

        <ChartPanel
          title="First-time guests"
          description="Newest first — connect them to a group quickly."
          className="lg:col-span-3"
          bodyClassName="p-0"
        >
          {d.firstTime.length ? (
            <div className="max-h-[320px] overflow-auto scroll-slim">
              <Table>
                <StickyTableHead>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>First visit</TableHead>
                    <TableHead>Group</TableHead>
                    <TableHead>Follow-up</TableHead>
                  </TableRow>
                </StickyTableHead>
                <TableBody>
                  {d.firstTime.map((f) => (
                    <TableRow key={f.id}>
                      <TableCell className="font-medium">{f.name}</TableCell>
                      <TableCell className="whitespace-nowrap text-ink-muted">{fmtDate(f.firstVisitAt)}</TableCell>
                      <TableCell>
                        {f.inGroup ? (
                          <Badge variant="outline" className="gap-1 border-transparent bg-success-bg text-[10px] text-success">
                            <CheckCircle2 className="h-3 w-3" aria-hidden /> In group
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] text-ink-muted">No group</Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant="outline"
                          className={cn(
                            "capitalize text-[10px]",
                            f.followUpStatus === "completed" && "border-transparent bg-success-bg text-success",
                            f.followUpStatus === "pending" && "border-transparent bg-warning-bg text-warning",
                          )}
                        >
                          {f.followUpStatus.replace("_", " ")}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : <div className="p-4"><EmptyState title="No first-time guests in the period" /></div>}
        </ChartPanel>
      </div>

      <ChartPanel title="Stage moves" description="Lifecycle changes in the period, newest first.">
        {d.movedStages.length ? (
          <ol className="max-h-80 space-y-1 overflow-y-auto scroll-slim">
            {d.movedStages.map((m, i) => (
              <li key={`${m.name}-${i}`} className="flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-sunken">
                <span className="font-medium text-ink">{m.name}</span>
                <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                  <span className="capitalize">{m.from?.replace("_", " ") ?? "—"}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden />
                  <span className="capitalize text-ink-secondary">{m.to.replace("_", " ")}</span>
                </span>
                <span className="ml-auto text-[11px] tabular-nums text-ink-muted">{fmtDateTime(m.at)}</span>
              </li>
            ))}
          </ol>
        ) : <EmptyState title="No stage moves in the period" />}
      </ChartPanel>
    </div>
  );
}

// ── Definitions ──────────────────────────────────────────────────────────────
function DefinitionsTab() {
  const q = useApiQuery<{ items: MetricDefDTO[] }>(["reports", "dictionary"], "/reports/metric-dictionary");
  const [query, setQuery] = useState("");

  const items = useMemo(() => {
    const all = q.data?.items ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return all;
    return all.filter(
      (m) =>
        m.name.toLowerCase().includes(needle) ||
        m.definition.toLowerCase().includes(needle) ||
        m.formula.toLowerCase().includes(needle),
    );
  }, [q.data, query]);

  if (q.isLoading) return <LoadingBlock />;
  if (q.error) return <ErrorBlock error={q.error} />;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-surface p-4 shadow-xs">
        <div className="flex flex-wrap items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-warning-bg text-warning">
            <BookOpen className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-sm font-semibold text-ink">Why definitions are published</h3>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-secondary">
              Two churches of the same size can honestly report very different numbers — because words like
              “attender” mean different things to different teams. Every metric in ChurchOS is computed by one
              formula, and that formula is published here in plain language.
            </p>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search metrics…"
              aria-label="Search metric definitions"
              className="h-9 w-48 rounded-full pl-8 text-xs"
            />
          </div>
        </div>
      </div>

      {items.length ? (
        <div className="grid gap-3 md:grid-cols-2">
          {items.map((m) => (
            <article key={m.key} className="rounded-xl border border-border bg-surface p-4 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-ink">{m.name}</h3>
                <Badge variant="outline" className="shrink-0 border-transparent bg-success-bg text-[10px] text-success">
                  Published
                </Badge>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">{m.definition}</p>
              <code className="mt-3 block rounded-md bg-surface-sunken px-2.5 py-2 font-mono text-[11px] leading-relaxed text-ink-muted">
                {m.formula}
              </code>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          title={query ? "No metrics match" : "No metric definitions"}
          description={query ? "Try a different word, or clear the search." : undefined}
        />
      )}
    </div>
  );
}
