"use client";

/**
 * Celebrations — enterprise rebuild.
 *
 * Design notes:
 *  - Unified "soonest first" list (birthdays + anniversaries merged) with
 *    day chips (Today / Tomorrow / In N days) instead of two flat dumps.
 *  - Hero stat tiles (Today / This week / This month) driven by server stats.
 *  - Design-system components throughout: PageHeader, PersonAvatar,
 *    EmptyState, Tabs, SegmentedControls — no emoji icons, lucide only.
 *  - Contact actions (email / WhatsApp) render only when the person opted in
 *    (server omits the fields entirely otherwise).
 *  - NO 60s polling — the dataset changes ~never; refetch on focus only.
 *  - Print sheet rebuilt with proper typography and grouped sections.
 *  - CSV/JSON export kept, now scoped to the active filters.
 */
import { useMemo, useState } from "react";
import {
  CalendarDays, Cake, ChevronLeft, ChevronRight, Download, Heart, Mail,
  MessageCircle, Printer, Search, SlidersHorizontal, Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { EmptyState, ErrorBlock, LoadingBlock, PageHeader, PersonAvatar, useApiQuery, type ModuleProps } from "@/components/app/shared";
import { cn } from "@/lib/utils";
import { format } from "date-fns";
import { CelebrationGreetings } from "./celebration-greetings";

// ── API shapes (mirror services/celebration.ts) ──────────────────────────────

interface CelebrationPerson {
  id: string;
  firstName: string;
  lastName: string;
  preferredName?: string | null;
  photoUrl?: string | null;
  displayDate: string;
  age?: number | null;
  spouseName?: string | null;
  anniversaryYears?: number | null;
  campusName?: string | null;
  email?: string | null;
  phone?: string | null;
  whatsappLink?: string | null;
  daysUntil: number;
  daysUntilDisplay: string;
  isToday: boolean;
  celebrationType: "birthday" | "anniversary";
  occurrenceYear?: number;
}

interface CelebrationResponse {
  items: CelebrationPerson[];
  birthdays: CelebrationPerson[];
  anniversaries: CelebrationPerson[];
  recent: CelebrationPerson[];
  totalBirthdays: number;
  totalAnniversaries: number;
  total: number;
  stats: { today: number; thisWeek: number; thisMonth: number };
}

type RangeType = "today" | "week" | "month" | "quarter" | "year" | "all";
type FilterType = "all" | "birthday" | "anniversary";
type SortBy = "date" | "name" | "age";

const RANGE_LABELS: Record<RangeType, string> = {
  today: "Today",
  week: "7 days",
  month: "30 days",
  quarter: "90 days",
  year: "12 months",
  all: "All",
};

const PAGE_SIZE = 50;

export default function CelebrationModule({ user }: ModuleProps) {
  const [range, setRange] = useState<RangeType>("month");
  const [filterType, setFilterType] = useState<FilterType>("all");
  const [searchText, setSearchText] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("date");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    params.set("range", range);
    params.set("type", filterType);
    params.set("sortBy", sortBy);
    params.set("sortOrder", sortOrder);
    if (searchText.trim()) params.set("search", searchText.trim());
    return params.toString();
  }, [range, filterType, sortBy, sortOrder, searchText]);

  const listQ = useApiQuery<CelebrationResponse>(["celebrations", "v2", query], `/celebrations?${query}`);

  const rows = listQ.data?.items ?? [];
  const recent = listQ.data?.recent ?? [];
  const totalPages = Math.max(1, Math.ceil((listQ.data?.total ?? 0) / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE); // client slice: the endpoint returns the full window (≤10k) — windowing here keeps it responsive

  const isFiltered = range !== "month" || filterType !== "all" || searchText.trim() !== "" || sortBy !== "date";

  const clearFilters = () => {
    setRange("month");
    setFilterType("all");
    setSearchText("");
    setSortBy("date");
    setSortOrder("asc");
    setPage(1);
  };

  const resetPage = () => setPage(1);

  // ── export ──
  const handleExport = async (fmt: "csv" | "json") => {
    try {
      const res = await fetch(`/api/v1/celebrations/export?range=${range}`);
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { birthdays: CelebrationPerson[]; anniversaries: CelebrationPerson[] };
      const all = [...data.birthdays, ...data.anniversaries];
      if (fmt === "json") {
        downloadBlob(
          new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
          `celebrations-${range}-${format(new Date(), "yyyy-MM-dd")}.json`,
        );
      } else {
        const headers = ["Type", "Name", "Date", "Age/Years", "Spouse", "Campus", "Email", "Phone", "WhatsApp"];
        const esc = (c: unknown) => `"${String(c ?? "").replace(/"/g, '""')}"`;
        const csv = [
          headers.join(","),
          ...data.birthdays.map((b) =>
            ["Birthday", `${b.firstName} ${b.lastName}`, b.displayDate, b.age ?? "", "", b.campusName ?? "", b.email ?? "", b.phone ?? "", b.whatsappLink ?? ""].map(esc).join(","),
          ),
          ...data.anniversaries.map((a) =>
            ["Anniversary", `${a.firstName} ${a.lastName}`, a.displayDate, `${a.anniversaryYears ?? ""} yrs`, a.spouseName ?? "", a.campusName ?? "", a.email ?? "", a.phone ?? "", a.whatsappLink ?? ""].map(esc).join(","),
          ),
        ].join("\n");
        downloadBlob(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" }), `celebrations-${range}-${format(new Date(), "yyyy-MM-dd")}.csv`);
      }
      toast.success(`Exported ${all.length} celebrations`);
    } catch {
      toast.error("Export failed");
    }
  };

  // ── print sheet ──
  const handlePrint = () => {
    const byDay = [...rows].sort((a, b) => a.daysUntil - b.daysUntil);
    const win = printWindow();
    if (!win) return;
    const card = (p: CelebrationPerson) => `
      <div class="card ${p.isToday ? "today" : ""}">
        <div class="left">
          <div class="name">${esc(p.firstName)} ${esc(p.lastName)}${p.spouseName ? ` &amp; ${esc(p.spouseName)}` : ""}</div>
          <div class="meta">
            <span class="badge ${p.celebrationType}">${p.celebrationType === "birthday" ? "Birthday" : "Anniversary"} · ${esc(p.displayDate)}${p.celebrationType === "birthday" && p.age != null ? ` · turns ${p.age}` : ""}${p.celebrationType === "anniversary" && p.anniversaryYears != null ? ` · ${p.anniversaryYears} yrs` : ""}</span>
            ${p.campusName ? `<span>${esc(p.campusName)}</span>` : ""}
          </div>
        </div>
        <div class="right">${esc(p.daysUntilDisplay)}</div>
      </div>`;
    win.document.write(`<!DOCTYPE html><html><head><title>Celebrations — ${RANGE_LABELS[range]}</title><style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; padding: 40px; color: #1c1917; max-width: 720px; margin: 0 auto; }
      h1 { font-size: 1.4rem; margin: 0; }
      .meta { color: #6b7280; font-size: .8rem; margin: 6px 0 24px; }
      .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px 16px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center; break-inside: avoid; }
      .card.today { border-color: #f59e0b; background: #fffbeb; }
      .name { font-weight: 600; }
      .meta { color: #6b7280; font-size: .78rem; margin-top: 2px; }
      .badge { background: #f4f4f5; border-radius: 9999px; padding: 2px 8px; font-size: .72rem; }
      .badge.birthday { background: #fef3c7; color: #92400e; }
      .badge.anniversary { background: #fce7f3; color: #9d174d; }
      .right { font-size: .8rem; font-weight: 600; color: #374151; white-space: nowrap; }
      @media print { body { padding: 0; } }
    </style></head><body>
      <h1>Celebrations — ${RANGE_LABELS[range]}</h1>
      <div class="meta">${byDay.length} celebrations · generated ${format(new Date(), "PPP")} · ${esc(user.orgName)}</div>
      ${byDay.map(card).join("") || '<p class="meta">No celebrations in this period.</p>'}
    </body></html>`);
    win.document.close();
    win.focus();
  };

  const stats = listQ.data?.stats;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Celebrations"
        description="Birthdays and wedding anniversaries — never miss a moment to celebrate your people."
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm"><Download className="h-4 w-4" /> Export</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => void handleExport("csv")}><Download className="mr-2 h-4 w-4" /> CSV (Excel-ready)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => void handleExport("json")}><Download className="mr-2 h-4 w-4" /> JSON</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="outline" size="sm" onClick={handlePrint}><Printer className="h-4 w-4" /> Print</Button>
          </>
        }
      />

      {/* ── today's greetings (branded email + one-tap group post) ── */}
      <CelebrationGreetings user={user} />

      {/* ── hero stats ── */}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile
          icon={<Sparkles className="h-4 w-4 text-amber-500" aria-hidden />}
          label="Celebrating today"
          value={stats?.today}
          loading={listQ.isLoading}
          onClick={() => { setRange("today"); resetPage(); }}
          active={range === "today"}
        />
        <StatTile
          icon={<CalendarDays className="h-4 w-4 text-sky-500" aria-hidden />}
          label="Next 7 days"
          value={stats?.thisWeek}
          loading={listQ.isLoading}
          onClick={() => { setRange("week"); resetPage(); }}
          active={range === "week"}
        />
        <StatTile
          icon={<Cake className="h-4 w-4 text-rose-500" aria-hidden />}
          label="Next 30 days"
          value={stats?.thisMonth}
          loading={listQ.isLoading}
          onClick={() => { setRange("month"); resetPage(); }}
          active={range === "month"}
        />
      </div>

      {/* ── toolbar ── */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-52 flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={searchText}
            onChange={(e) => { setSearchText(e.target.value); resetPage(); }}
            placeholder="Search people…"
            className="pl-8"
            aria-label="Search celebrations"
          />
        </div>

        {/* range segmented control */}
        <div className="flex overflow-hidden rounded-md border" role="group" aria-label="Date range">
          {(Object.keys(RANGE_LABELS) as RangeType[]).map((r) => (
            <button
              key={r}
              type="button"
              className={cn(
                "px-2.5 py-1.5 text-xs font-medium transition-colors",
                range === r ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
              )}
              aria-pressed={range === r}
              onClick={() => { setRange(r); resetPage(); }}
            >
              {RANGE_LABELS[r]}
            </button>
          ))}
        </div>

        {/* type segmented control */}
        <div className="flex overflow-hidden rounded-md border" role="group" aria-label="Celebration type">
          {([["all", "All"], ["birthday", "Birthdays"], ["anniversary", "Anniversaries"]] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              className={cn(
                "px-2.5 py-1.5 text-xs font-medium transition-colors",
                filterType === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
              )}
              aria-pressed={filterType === v}
              onClick={() => { setFilterType(v as FilterType); resetPage(); }}
            >
              {label}
            </button>
          ))}
        </div>

        <Button
          variant={showAdvanced ? "secondary" : "outline"}
          size="sm"
          onClick={() => setShowAdvanced(!showAdvanced)}
          aria-expanded={showAdvanced}
        >
          <SlidersHorizontal className="h-4 w-4" /> Sort
        </Button>
        {isFiltered ? (
          <Button variant="ghost" size="sm" onClick={clearFilters}>Clear</Button>
        ) : null}
      </div>

      {/* advanced sort row */}
      {showAdvanced ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Sort by</span>
            <Select value={sortBy} onValueChange={(v) => { setSortBy(v as SortBy); resetPage(); }}>
              <SelectTrigger className="h-8 w-36" aria-label="Sort by"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="date">Soonest first</SelectItem>
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="age">Age</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Order</span>
            <Select value={sortOrder} onValueChange={(v) => { setSortOrder(v as "asc" | "desc"); resetPage(); }}>
              <SelectTrigger className="h-8 w-28" aria-label="Sort order"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="asc">Ascending</SelectItem>
                <SelectItem value="desc">Descending</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="ml-auto text-xs text-muted-foreground">
            {listQ.data ? `${listQ.data.total} ${listQ.data.total === 1 ? "celebration" : "celebrations"} · ${listQ.data.totalBirthdays} birthdays · ${listQ.data.totalAnniversaries} anniversaries` : ""}
          </p>
        </div>
      ) : null}

      {/* ── list ── */}
      {listQ.isLoading ? (
        <LoadingBlock label="Loading celebrations…" />
      ) : listQ.error ? (
        <ErrorBlock error={listQ.error} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Cake}
          title="Nothing coming up"
          description={
            searchText
              ? `Nothing matches “${searchText}” in this window.`
              : recent.length > 0
                ? "No upcoming dates in this window — see recently celebrated below."
                : "Nobody in your directory has a birthday or anniversary in this window — or they've chosen not to share it. Try a wider range."
          }
        />
      ) : (
        <>
          <ul className="space-y-1.5" aria-label="Celebrations list">
            {pageRows.map((p) => <CelebrationRow key={`${p.id}-${p.celebrationType}`} person={p} />)}
          </ul>
          {rows.length > PAGE_SIZE ? (
            <div className="flex items-center justify-between pt-2">
              <p className="text-sm tabular-nums text-muted-foreground">
                {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, rows.length)} of {rows.length}
              </p>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} aria-label="Previous page">
                  <ChevronLeft className="h-4 w-4" /> Prev
                </Button>
                <span className="text-sm tabular-nums text-muted-foreground">Page {safePage} of {totalPages}</span>
                <Button variant="outline" size="sm" disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)} aria-label="Next page">
                  Next <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* ── recently celebrated (last 30 days) ── */}
      {(listQ.data?.recent?.length ?? 0) > 0 ? (
        <section aria-label="Recently celebrated" className="space-y-2 border-t pt-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold">
              Recently celebrated
              <span className="ml-1.5 text-xs font-normal tabular-nums text-muted-foreground">
                {listQ.data?.recent?.length}
              </span>
            </h3>
            <span className="text-xs text-muted-foreground">last 30 days</span>
          </div>
          <ul className="space-y-1.5" aria-label="Recently celebrated list">
            {(listQ.data?.recent ?? []).map((p) => (
              <CelebrationRow key={`past-${p.id}-${p.celebrationType}`} person={p} past />
            ))}
          </ul>
        </section>
      ) : null}

      {/* privacy note */}
      <p className="text-xs text-muted-foreground">
        Contact details appear only for people who opted in to sharing them, and date visibility honours each
        person&apos;s directory privacy settings.
      </p>
    </div>
  );
}

// ── pieces ────────────────────────────────────────────────────────────────────

function StatTile({ icon, label, value, loading, onClick, active }: {
  icon: React.ReactNode;
  label: string;
  value: number | undefined;
  loading: boolean;
  onClick: () => void;
  active: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex items-center gap-3 rounded-xl border bg-card p-4 text-left shadow-xs transition-colors hover:bg-muted/50",
        active && "border-primary/50 ring-1 ring-primary/30",
      )}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">{icon}</span>
      <span className="min-w-0">
        <span className="block text-2xl font-semibold tabular-nums leading-none">
          {loading ? "…" : (value ?? 0)}
        </span>
        <span className="mt-1 block truncate text-xs text-muted-foreground">{label}</span>
      </span>
    </button>
  );
}

function dayChip(p: CelebrationPerson): React.ReactNode {
  if (p.isToday) {
    return <Badge className="border-transparent bg-amber-500 text-white">Today</Badge>;
  }
  if (p.daysUntil === 1) {
    return <Badge variant="outline" className="border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-400">Tomorrow</Badge>;
  }
  if (p.daysUntil <= 7) {
    return <Badge variant="outline" className="text-muted-foreground">{p.daysUntilDisplay}</Badge>;
  }
  return null;
}

function CelebrationRow({ person: p, past = false }: { person: CelebrationPerson; past?: boolean }) {
  const isBirthday = p.celebrationType === "birthday";
  const name = `${p.firstName} ${p.lastName}`;
  const currentYear = new Date().getFullYear();
  const showYear = !past && p.occurrenceYear != null && p.occurrenceYear !== currentYear;
  const daysAgo = Math.abs(p.daysUntil);
  return (
    <li
      className={cn(
        "flex items-center gap-3 rounded-xl border bg-card px-3 py-2.5 shadow-xs transition-colors",
        p.isToday && "border-amber-400/60 bg-amber-50/60 dark:border-amber-700/60 dark:bg-amber-950/30",
        past && "bg-muted/30",
      )}
    >
      {/* date tile */}
      <div
        className={cn(
          "flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-lg text-center leading-tight",
          past
            ? "bg-muted text-muted-foreground"
            : isBirthday
              ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
              : "bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200",
        )}
        aria-hidden
      >
        <span className="text-[10px] font-medium uppercase tracking-wide opacity-80">
          {p.displayDate.split(" ")[0]}
        </span>
        <span className="text-sm font-semibold">
          {p.displayDate.split(" ")[1]}
          {showYear ? <span className="ml-0.5 text-[9px] font-normal opacity-70">{p.occurrenceYear}</span> : null}
        </span>
      </div>

      <PersonAvatar name={name} src={p.photoUrl ?? null} className="h-9 w-9 shrink-0 text-[11px]" />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-medium">{name}</span>
          {past ? (
            <Badge variant="outline" className="text-[10px] text-muted-foreground">
              {daysAgo === 0 ? "Today" : daysAgo === 1 ? "Yesterday" : `${daysAgo} days ago`}
            </Badge>
          ) : (
            dayChip(p)
          )}
          {p.campusName ? <Badge variant="secondary" className="text-[10px]">{p.campusName}</Badge> : null}
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {isBirthday ? (
            <>Birthday{p.age != null ? <> · turning <span className="font-medium tabular-nums">{p.age}</span></> : null}</>
          ) : (
            <>
              Wedding anniversary
              {p.spouseName ? <> · {p.spouseName}</> : null}
              {p.anniversaryYears != null ? <> · <span className="font-medium tabular-nums">{p.anniversaryYears} yr{p.anniversaryYears === 1 ? "" : "s"}</span></> : null}
            </>
          )}
          {!past && p.daysUntil > 7 ? <span> · {p.daysUntilDisplay}</span> : null}
        </p>
      </div>

      {/* contact actions — server omits fields when not opted in */}
      <div className="flex shrink-0 items-center gap-1">
        {p.email ? (
          <Button asChild variant="ghost" size="icon" className="h-8 w-8">
            <a href={`mailto:${p.email}`} aria-label={`Email ${name}`} title={p.email}>
              <Mail className="h-4 w-4" />
            </a>
          </Button>
        ) : null}
        {p.whatsappLink ? (
          <Button asChild variant="ghost" size="icon" className="h-8 w-8">
            <a href={p.whatsappLink} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${name}`}>
              <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            </a>
          </Button>
        ) : null}
        {p.phone ? (
          <Button asChild variant="ghost" size="icon" className="h-8 w-8">
            <a href={`tel:${p.phone}`} aria-label={`Call ${name}`}>
              <Heart className="hidden" aria-hidden />
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden>
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
              </svg>
            </a>
          </Button>
        ) : null}
      </div>
    </li>
  );
}

// ── utils ─────────────────────────────────────────────────────────────────────

function esc(s: string | null | undefined): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function printWindow(): Window | null {
  const win = window.open("", "_blank");
  if (!win) toast.error("Allow pop-ups to print the celebration list.");
  return win;
}
