"use client";

/**
 * People Workspace — a new, deliberately different People surface:
 *   left rail (segments + sections) · centre directory · right inspector.
 * Reads the same permission-scoped /people/v2 endpoints as the classic CRM,
 * so privacy tiers, saved filters and server-side search still apply.
 */
import { useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { LIFECYCLE_STAGES, STAGE_LABELS, canDo, fmtDate, type SessionUser } from "@/lib/types";
import { useApiQuery, EmptyState, ErrorBlock, LoadingBlock, PersonAvatar } from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowUpRight, Building2, Cake, CalendarClock, ChevronRight, ClipboardList,
  FileHeart, FolderOpen, HandCoins, LayoutGrid, Mail, MessageSquare, Phone,
  Search, ShieldCheck, Sparkles, Table2, UserRound, Users, UserX, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { CrmInsights, CrmListResponse, CrmPersonRow } from "./crm/crm-shared";

interface Props {
  user: SessionUser;
  onOpenProfile: (id: string) => void;
  /** Secondary People sections are rendered by the parent tab shell. */
  onSection: (key: string) => void;
}

const STAGE_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  guest: UserRound,
  returning_guest: Users,
  attender: CalendarClock,
  member: ShieldCheck,
  leader: Sparkles,
  inactive: UserX,
};

const STAGE_TONE: Record<string, string> = {
  guest: "bg-warning-bg text-warning",
  returning_guest: "bg-info-bg text-info",
  attender: "bg-violet-bg text-violet",
  member: "bg-success-bg text-success",
  leader: "bg-primary/10 text-primary",
  inactive: "bg-surface-sunken text-ink-muted",
};

function ago(iso: string | null): string {
  if (!iso) return "Never";
  const days = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 86_400_000));
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 30) return `${days}d ago`;
  return fmtDate(iso);
}

export default function PeopleWorkspace({ user, onOpenProfile, onSection }: Props) {
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState("");
  const [view, setView] = useState<"table" | "cards">("table");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState<"name" | "lastSeen">("name");

  const canMessage = (user.permissions ?? []).some(
    (p) => p === "comms.send" || p === "comms.email.send" || p === "comms.sms.send" || p === "comms.whatsapp.send",
  );

  const list = useInfiniteQuery({
    queryKey: ["people", "workspace", search, stage, sort],
    queryFn: ({ pageParam }) => api.post<CrmListResponse>("/people/v2/list", {
      search: search || undefined,
      filters: stage ? { match: "all", conditions: [{ field: "stage", op: "is", value: stage }] } : undefined,
      sort,
      dir: "asc",
      cursor: pageParam,
      pageSize: 60,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const insights = useApiQuery<CrmInsights>(["people", "v2", "insights"], "/people/v2/insights");

  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const total = list.data?.pages[0]?.total ?? 0;
  const stageCounts = list.data?.pages[0]?.stageCounts ?? {};
  const person = rows.find((r) => r.id === selected) ?? null;

  function chooseStage(next: string) {
    setStage((s) => (s === next ? "" : next));
    setSelected(null);
  }

  const sections = [
    { key: "households", label: "Households", icon: Building2 },
    { key: "followups", label: "Follow-ups", icon: ClipboardList },
    { key: "smartlists", label: "Smart lists", icon: FolderOpen },
    { key: "datahealth", label: "Data health", icon: FileHeart },
    { key: "fields", label: "Fields", icon: LayoutGrid },
    { key: "forms", label: "Forms", icon: ClipboardList },
  ];

  return (
    <div className="flex min-h-0 gap-4">
      {/* LEFT RAIL */}
      <aside className="hidden w-52 shrink-0 flex-col gap-3 xl:flex">
        <Card className="gap-0 py-0">
          <CardContent className="px-3 py-3">
            <p className="px-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">Workspace</p>
            <nav className="mt-2 space-y-0.5" aria-label="People segments">
              <button
                type="button"
                onClick={() => chooseStage("")}
                className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors", !stage ? "bg-primary/8 font-medium text-primary" : "text-ink-secondary hover:bg-surface-sunken")}
              >
                <Users className="h-4 w-4" aria-hidden /> All people
                <span className="ml-auto text-xs tabular-nums text-ink-muted">{total}</span>
              </button>
              {LIFECYCLE_STAGES.filter((s) => s !== "archived").map((s) => {
                const Icon = STAGE_ICON[s] ?? UserRound;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => chooseStage(s)}
                    className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors", stage === s ? "bg-primary/8 font-medium text-primary" : "text-ink-secondary hover:bg-surface-sunken")}
                  >
                    <Icon className="h-4 w-4" aria-hidden /> {STAGE_LABELS[s] ?? s}
                    <span className="ml-auto text-xs tabular-nums text-ink-muted">{stageCounts[s] ?? 0}</span>
                  </button>
                );
              })}
            </nav>
            <div className="my-3 border-t border-border" />
            <p className="px-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">Collections</p>
            <nav className="mt-2 space-y-0.5" aria-label="People sections">
              {sections.map((s) => {
                const Icon = s.icon;
                return (
                  <button key={s.key} type="button" onClick={() => onSection(s.key)} className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-ink-secondary transition-colors hover:bg-surface-sunken">
                    <Icon className="h-4 w-4" aria-hidden /> {s.label}
                    <ChevronRight className="ml-auto h-3.5 w-3.5 text-ink-muted" aria-hidden />
                  </button>
                );
              })}
            </nav>
          </CardContent>
        </Card>
        {insights.data ? (
          <Card className="gap-0 py-0 bg-surface-sunken/50">
            <CardContent className="px-3 py-3">
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">At a glance</p>
              <div className="mt-2 space-y-1.5">
                {[
                  { label: "New this month", value: insights.data.stats.newThisMonth, icon: Sparkles, tone: "text-success" },
                  { label: "Not seen 4+ weeks", value: insights.data.stats.notSeenIn4Weeks, icon: CalendarClock, tone: "text-warning" },
                  { label: "Birthdays this week", value: insights.data.stats.birthdaysThisWeek, icon: Cake, tone: "text-violet" },
                ].map((m) => {
                  const Icon = m.icon;
                  return (
                    <div key={m.label} className="flex items-center gap-2 text-xs">
                      <Icon className={cn("h-3.5 w-3.5", m.tone)} aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-ink-muted">{m.label}</span>
                      <span className="font-semibold tabular-nums text-ink">{m.value}</span>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        ) : null}
      </aside>

      {/* CENTRE DIRECTORY */}
      <section className="min-w-0 flex-1 space-y-3">
        <Card className="gap-0 py-0">
          <CardContent className="flex flex-wrap items-center gap-2 px-3 py-2.5">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email, phone…" aria-label="Search people" className="h-9 pl-8" />
            </div>
            <div className="flex rounded-lg border border-border p-0.5">
              {(["table", "cards"] as const).map((v) => {
                const Icon = v === "table" ? Table2 : LayoutGrid;
                return (
                  <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v} aria-label={`${v} view`}
                    className={cn("rounded-md p-1.5 transition-colors", view === v ? "bg-primary text-primary-foreground" : "text-ink-muted hover:text-ink")}>
                    <Icon className="h-4 w-4" aria-hidden />
                  </button>
                );
              })}
            </div>
            <Button variant="outline" size="sm" className="h-9" onClick={() => setSort((s) => (s === "name" ? "lastSeen" : "name"))}>
              Sort: {sort === "name" ? "Name" : "Last seen"}
            </Button>
            {stage ? (
              <Button variant="ghost" size="sm" className="h-9 gap-1 text-ink-muted" onClick={() => setStage("")} aria-label="Clear stage filter">
                <X className="h-3.5 w-3.5" aria-hidden /> {STAGE_LABELS[stage] ?? stage}
              </Button>
            ) : null}
          </CardContent>
        </Card>

        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-xs text-ink-muted">
            <span className="font-semibold tabular-nums text-ink">{total}</span> people
            {stage ? ` · ${STAGE_LABELS[stage] ?? stage}` : ""}
            {list.isFetching ? " · updating…" : ""}
          </p>
          <p className="hidden text-xs text-ink-muted sm:block">Select a person to see their details →</p>
        </div>

        {list.isLoading ? (
          <LoadingBlock label="Loading the directory." />
        ) : list.error ? (
          <ErrorBlock error={list.error} />
        ) : rows.length === 0 ? (
          <Card><CardContent className="py-12">
            <EmptyState icon={Users} title="No people found" description="Try a different search or stage." />
          </CardContent></Card>
        ) : view === "table" ? (
          <Card className="gap-0 py-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-border bg-surface-sunken/50 text-left text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
                    <th className="px-4 py-2.5">Person</th>
                    <th className="px-3 py-2.5">Stage</th>
                    <th className="px-3 py-2.5">Contact</th>
                    <th className="px-3 py-2.5">Groups</th>
                    <th className="px-3 py-2.5">Last seen</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {rows.map((p) => (
                    <tr key={p.id}
                      onClick={() => setSelected(p.id)}
                      onDoubleClick={() => onOpenProfile(p.id)}
                      className={cn("cursor-pointer transition-colors hover:bg-surface-sunken/70", selected === p.id && "bg-primary/5")}
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <PersonAvatar name={`${p.firstName} ${p.lastName}`} src={p.photoUrl} className="h-8 w-8 text-[11px]" />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ink">{p.firstName} {p.lastName}</p>
                            <p className="truncate text-xs text-ink-muted">{p.email ?? "No email"}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5"><Badge variant="outline" className={cn("border-transparent text-[10px] font-medium", STAGE_TONE[p.lifecycleStage] ?? "bg-surface-sunken text-ink-muted")}>{STAGE_LABELS[p.lifecycleStage] ?? p.lifecycleStage}</Badge></td>
                      <td className="px-3 py-2.5 text-xs text-ink-secondary">{p.phoneDisplay ?? "—"}</td>
                      <td className="px-3 py-2.5 text-xs tabular-nums text-ink-muted">{p.groups?.length ?? 0}</td>
                      <td className="px-3 py-2.5 text-xs text-ink-muted">{ago(p.lastAttendedAt)}</td>
                      <td className="px-3 py-2.5">
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Open ${p.firstName} ${p.lastName}`} onClick={(e) => { e.stopPropagation(); onOpenProfile(p.id); }}>
                          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {rows.map((p) => (
              <Card key={p.id} role="button" tabIndex={0}
                onClick={() => setSelected(p.id)}
                onKeyDown={(e) => { if (e.key === "Enter") setSelected(p.id); }}
                onDoubleClick={() => onOpenProfile(p.id)}
                className={cn("cursor-pointer gap-2 py-4 transition-shadow hover:shadow-xs", selected === p.id && "ring-2 ring-primary")}
              >
                <CardContent className="px-4">
                  <div className="flex items-start gap-3">
                    <PersonAvatar name={`${p.firstName} ${p.lastName}`} src={p.photoUrl} className="h-10 w-10" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-ink">{p.firstName} {p.lastName}</p>
                      <p className="truncate text-xs text-ink-muted">{p.email ?? p.phoneDisplay ?? "No contact"}</p>
                    </div>
                    <Badge variant="outline" className={cn("border-transparent text-[10px]", STAGE_TONE[p.lifecycleStage] ?? "bg-surface-sunken")}>{STAGE_LABELS[p.lifecycleStage] ?? p.lifecycleStage}</Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {(p.tags ?? []).slice(0, 3).map((t) => <Badge key={t.id} variant="outline" className="border-transparent bg-surface-sunken text-[10px] text-ink-muted">{t.name}</Badge>)}
                  </div>
                  <p className="mt-3 text-xs text-ink-muted">Last seen {ago(p.lastAttendedAt)} · {p.groups?.length ?? 0} group(s)</p>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {list.hasNextPage ? (
          <div className="flex justify-center pt-2">
            <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              {list.isFetchingNextPage ? "Loading…" : "Load more people"}
            </Button>
          </div>
        ) : null}
      </section>

      {/* RIGHT INSPECTOR */}
      <aside className="hidden w-72 shrink-0 lg:block">
        <Card className="sticky top-4 gap-0 py-0">
          {person ? (
            <CardContent className="px-4 py-4">
              <div className="flex items-start gap-3">
                <PersonAvatar name={`${person.firstName} ${person.lastName}`} src={person.photoUrl} className="h-12 w-12" />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate font-display text-base font-semibold text-ink">{person.firstName} {person.lastName}</h3>
                  <p className="truncate text-xs text-ink-muted">{STAGE_LABELS[person.lifecycleStage] ?? person.lifecycleStage} · {person.age != null ? `${person.age} yrs` : "age unknown"}</p>
                </div>
                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Close inspector" onClick={() => setSelected(null)}><X className="h-3.5 w-3.5" aria-hidden /></Button>
              </div>
              <div className="mt-4 space-y-2 text-xs">
                {person.email ? <p className="flex items-center gap-2 text-ink-secondary"><Mail className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden /> <span className="truncate">{person.email}</span></p> : null}
                {person.phoneDisplay ? <p className="flex items-center gap-2 text-ink-secondary"><Phone className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden /> {person.phoneDisplay}</p> : null}
                {person.household ? <p className="flex items-center gap-2 text-ink-secondary"><Building2 className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden /> <span className="truncate">{person.household.name}</span></p> : null}
                <p className="flex items-center gap-2 text-ink-secondary"><CalendarClock className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden /> Last seen {ago(person.lastAttendedAt)}</p>
              </div>
              {(person.tags ?? []).length ? (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {person.tags.map((t) => <Badge key={t.id} variant="outline" className="border-transparent bg-surface-sunken text-[10px] text-ink-muted">{t.name}</Badge>)}
                </div>
              ) : null}
              <div className="mt-4 space-y-2 border-t border-border pt-4">
                <Button className="w-full gap-2" onClick={() => onOpenProfile(person.id)}>Open full profile <ArrowUpRight className="h-3.5 w-3.5" aria-hidden /></Button>
                {canMessage ? (
                  <Button variant="outline" className="w-full gap-2" onClick={() => window.dispatchEvent(new CustomEvent("chms:navigate", { detail: "comms" }))}>
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden /> Send a message
                  </Button>
                ) : null}
                {canDo(user, "giving.view.all") ? (
                  <Button variant="outline" className="w-full gap-2" onClick={() => window.dispatchEvent(new CustomEvent("chms:navigate", { detail: "giving" }))}>
                    <HandCoins className="h-3.5 w-3.5" aria-hidden /> Giving history
                  </Button>
                ) : null}
              </div>
            </CardContent>
          ) : (
            <CardContent className="flex min-h-52 flex-col items-center justify-center gap-2 px-5 py-8 text-center">
              <UserRound className="h-6 w-6 text-ink-muted" aria-hidden />
              <p className="text-sm font-medium text-ink">Select a person</p>
              <p className="text-xs leading-relaxed text-ink-muted">Pick a row to preview their details here without leaving the directory.</p>
            </CardContent>
          )}
        </Card>
      </aside>
    </div>
  );
}
