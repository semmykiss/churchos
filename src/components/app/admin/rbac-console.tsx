"use client";

/**
 * Access Control Center — the RBAC half of Administration.
 *
 * Roles are defined by a module access ladder (OFF → READ → EDIT → CREATE →
 * DELETE) plus a small set of advanced grants. Everything here edits those two
 * sources of truth through the audited /admin/roles endpoints; the effective
 * session is recomputed server-side on the next request.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, qs } from "@/lib/api";
import { ACCESS_LEVELS, fmtDateTime, type Paged, type PersonListItem, type SessionUser } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  BarChart3, Bot, BookOpen, CalendarDays, Check, ChevronDown, ChevronRight, CircleHelp, Copy, Eye,
  GitBranch, HandCoins, HandHeart, HeartHandshake, KeyRound, Landmark, LayoutDashboard, Lock,
  Megaphone, Mail, MessageCircle, Pencil, Plus, RotateCcw, Save, ScanLine, Search, ShieldCheck, SlidersHorizontal,
  Sparkles, Trash2, UserPlus, Users as UsersIcon, UsersRound, UserRound, Workflow,
} from "lucide-react";
import {
  EmptyState, ErrorBlock, LoadingBlock, PersonAvatar, Section, StatusBadge, useApiQuery,
} from "@/components/app/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

// ── DTOs ──────────────────────────────────────────────────────────────────────
export interface AccessRole {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  /** Advanced grants only — ladder permissions are derived from accessMatrix. */
  permissions: string[];
  /** 0=OFF 1=READ 2=EDIT 3=CREATE 4=DELETE. */
  accessMatrix: Record<string, number>;
  memberCount: number;
  heldByYou: boolean;
}
export interface MatrixModule { key: string; label: string; group: string; hint?: string }
export interface CataloguePermission { key: string; module: string; label: string; managedByMatrix?: boolean }
export interface AccessDTO {
  roles: AccessRole[];
  permissions: CataloguePermission[];
  modules: MatrixModule[];
  whoSeesGiving: string[];
  canManage: boolean;
  counts: { memberCount: number; userCount: number };
  you: { membershipId: string };
}
export interface MemberRow {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  status: string;
  lastLoginAt: string | null;
  personId: string | null;
  personName: string | null;
  roles: { id: string; key: string; name: string }[];
}
export interface AuditItem {
  id: string;
  createdAt: string;
  actorLabel?: string | null;
  actorType: string;
  action: string;
  entityType: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  integrity?: "chained" | "legacy";
}
export interface AuditPage { total: number; page?: number; pageSize?: number; items: AuditItem[] }
interface AuditIntegrity { ok: boolean; checked: number; legacy: number; brokenAt?: string }

function errMsg(err: unknown): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Something went wrong.";
}
function pretty(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}
function hasPerm(role: AccessRole, permKey: string): boolean {
  return role.permissions.includes(permKey) || role.permissions.includes("*");
}
function refreshSession() {
  window.dispatchEvent(new Event("chms:session-refresh"));
}
function randomPassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((n) => chars[n % chars.length]).join("");
}

const LEVEL_SHORT = ["OFF", "READ", "EDIT", "CREATE", "DELETE"] as const;
const GROUP_LABELS: Record<string, string> = {
  overview: "Overview", ministry: "Ministry", finance: "Finance & outreach",
  system: "System", ai: "AI assistant",
};
const GROUP_ORDER = ["overview", "ministry", "finance", "system", "ai"];
const MATRIX_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard, calendar: CalendarDays, people: UsersIcon, groups: UsersRound,
  checkin: ScanLine, events: CalendarDays, volunteers: HandHeart, care: HeartHandshake,
  pipeline: GitBranch, sermons: BookOpen, giving: HandCoins, accounting: Landmark,
  comms: Megaphone, whatsapp: MessageCircle, reports: BarChart3, workflows: Workflow,
  admin: ShieldCheck, portal: UserRound, ai: Sparkles, meetings: CalendarDays,
};

function levelTone(level: number): string {
  if (level === 0) return "bg-muted text-ink-muted";
  if (level === 1) return "bg-info-bg text-info";
  if (level === 2) return "bg-violet-bg text-violet";
  if (level === 3) return "bg-warning-bg text-warning";
  return "bg-danger-bg text-danger";
}
function modulesOn(role: AccessRole): number {
  return Object.values(role.accessMatrix ?? {}).filter((v) => Number(v) > 0).length;
}

// ── shared access mutations ───────────────────────────────────────────────────
function useAccessMutations() {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["admin", "access"] });

  const permMut = useMutation({
    mutationFn: (v: { roleId: string; permissions: string[] }) =>
      api.put(`/admin/roles/${v.roleId}/permissions`, { permissions: v.permissions }),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: ["admin", "access"] });
      const old = queryClient.getQueryData<AccessDTO>(["admin", "access"]);
      queryClient.setQueryData<AccessDTO>(["admin", "access"], (d) =>
        d ? { ...d, roles: d.roles.map((r) => (r.id === v.roleId ? { ...r, permissions: v.permissions } : r)) } : d);
      return { old };
    },
    onSuccess: () => refreshSession(),
    onError: (err, _v, ctx) => { if (ctx?.old) queryClient.setQueryData(["admin", "access"], ctx.old); toast.error(errMsg(err)); },
    onSettled: invalidate,
  });

  const matrixMut = useMutation({
    mutationFn: (v: { roleId: string; accessMatrix: Record<string, number> }) =>
      api.put(`/admin/roles/${v.roleId}/access-matrix`, { accessMatrix: v.accessMatrix }),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: ["admin", "access"] });
      const old = queryClient.getQueryData<AccessDTO>(["admin", "access"]);
      queryClient.setQueryData<AccessDTO>(["admin", "access"], (d) =>
        d ? { ...d, roles: d.roles.map((r) => (r.id === v.roleId ? { ...r, accessMatrix: v.accessMatrix } : r)) } : d);
      return { old };
    },
    onSuccess: () => { refreshSession(); toast.success("Access levels saved — enforced on members' next request."); },
    onError: (err, _v, ctx) => { if (ctx?.old) queryClient.setQueryData(["admin", "access"], ctx.old); toast.error(errMsg(err)); },
    onSettled: invalidate,
  });

  return { permMut, matrixMut, invalidate };
}

// ── overview ──────────────────────────────────────────────────────────────────
export function SecurityOverview({ onNavigate, onNewRole, onAddMember }: {
  onNavigate: (tab: string) => void;
  onNewRole: () => void;
  onAddMember: () => void;
}) {
  const accessQ = useApiQuery<AccessDTO>(["admin", "access"], "/admin/access");
  const membersQ = useApiQuery<{ items: MemberRow[] }>(["admin", "members", "overview"], "/admin/members");
  const auditQ = useApiQuery<AuditPage>(["admin", "audit", "overview"], "/audit-log?page=1");
  const access = accessQ.data;
  const roles = access?.roles ?? [];
  const members = membersQ.data?.items ?? [];

  const signals = useMemo(() => {
    const owners = members.filter((m) => m.roles.some((r) => r.key === "owner")).length;
    const noRole = members.filter((m) => !m.roles.length).length;
    const disabled = members.filter((m) => m.status !== "active").length;
    const adminManage = roles.filter((r) => r.key !== "owner" && (r.accessMatrix.admin ?? 0) >= 2).length;
    return { owners, noRole, disabled, adminManage };
  }, [members, roles]);

  if (accessQ.isLoading) return <LoadingBlock label="Loading security overview…" />;
  if (accessQ.error) return <ErrorBlock error={accessQ.error} />;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricTile label="Roles" value={roles.length} sub={`${roles.filter((r) => !r.isSystem).length} custom · ${roles.filter((r) => r.isSystem).length} system`} icon={ShieldCheck} onClick={() => onNavigate("roles")} />
        <MetricTile label="Members" value={access?.counts.memberCount ?? 0} sub={`${access?.counts.userCount ?? 0} sign-in accounts`} icon={UsersIcon} onClick={() => onNavigate("members")} />
        <MetricTile label="Modules live" value={new Set(roles.flatMap((r) => Object.entries(r.accessMatrix ?? {}).filter(([, v]) => Number(v) > 0).map(([k]) => k))).size} sub="At least one role can enter" icon={SlidersHorizontal} onClick={() => onNavigate("roles")} />
        <MetricTile label="Can see giving" value={access?.whoSeesGiving.length ?? 0} sub="Roles with donor-level visibility" icon={Eye} tone="violet" onClick={() => onNavigate("roles")} />
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="gap-0 overflow-hidden border-border bg-surface py-0">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-ink">Access posture</h2>
              <p className="mt-0.5 text-xs text-ink-muted">Live signals — review anything flagged before granting more access.</p>
            </div>
            <Badge variant="outline" className="border-transparent bg-success-bg text-success">Enforced</Badge>
          </div>
          <CardContent className="grid gap-2.5 p-5 sm:grid-cols-2">
            <SignalRow icon={KeyRound} label="Owner accounts" value={signals.owners} note={signals.owners > 2 ? "Review — full access" : "Expected"} tone={signals.owners > 2 ? "warning" : "good"} onClick={() => onNavigate("members")} />
            <SignalRow icon={CircleHelp} label="Members without a role" value={signals.noRole} note={signals.noRole ? "No permissions beyond defaults" : "Everyone assigned"} tone={signals.noRole ? "warning" : "good"} onClick={() => onNavigate("members")} />
            <SignalRow icon={Lock} label="Disabled accounts" value={signals.disabled} note="Sign-in blocked" tone="neutral" onClick={() => onNavigate("members")} />
            <SignalRow icon={ShieldCheck} label="Non-owner admins" value={signals.adminManage} note="Can manage roles & users" tone={signals.adminManage ? "info" : "good"} onClick={() => onNavigate("roles")} />
          </CardContent>
        </Card>

        <Card className="gap-0 overflow-hidden border-border bg-surface py-0">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-display text-[15px] font-semibold text-ink">How access is decided</h2>
            <p className="mt-0.5 text-xs text-ink-muted">One rule for the app, the API and Shepherd AI.</p>
          </div>
          <CardContent className="space-y-3 p-5">
            {[
              ["1", "Module level", "OFF / READ / EDIT / CREATE / DELETE per role. This is authoritative."],
              ["2", "Advanced grants", "Scoped extras such as verification, approvals and confidential notes."],
              ["3", "Enforced everywhere", "Navigation, every API route and every Shepherd tool read the same session."],
            ].map(([n, title, body]) => (
              <div key={n} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{n}</span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{title}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{body}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card className="gap-0 overflow-hidden border-border bg-surface py-0">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
            <div>
              <h2 className="font-display text-[15px] font-semibold text-ink">Recent access activity</h2>
              <p className="mt-0.5 text-xs text-ink-muted">Latest audited changes to roles, members and settings.</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => onNavigate("audit")}>View all <ChevronRight /></Button>
          </div>
          <CardContent className="p-2">
            {!auditQ.data?.items.length ? <EmptyState icon={Bot} title="No activity yet" description="Changes to access are recorded here." /> : (
              <ul className="divide-y divide-border">
                {auditQ.data.items.slice(0, 5).map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", a.action.startsWith("role") ? "bg-primary" : "bg-ink-muted/50")} aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">{a.action.replace(/\./g, " · ")}</span>
                    <span className="truncate text-xs text-ink-muted">{a.actorLabel ?? a.actorType}</span>
                    <span className="whitespace-nowrap text-xs tabular-nums text-ink-muted">{fmtDateTime(a.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="gap-0 overflow-hidden border-border bg-surface py-0">
          <div className="border-b border-border px-5 py-4">
            <h2 className="font-display text-[15px] font-semibold text-ink">Quick actions</h2>
            <p className="mt-0.5 text-xs text-ink-muted">Common tasks, with every change audited.</p>
          </div>
          <CardContent className="grid gap-2 p-5">
            <Button variant="outline" className="justify-start" disabled={!access?.canManage} onClick={onNewRole}><Plus /> Create a role</Button>
            <Button variant="outline" className="justify-start" disabled={!access?.canManage} onClick={onAddMember}><UserPlus /> Add a member account</Button>
            <Button variant="outline" className="justify-start" onClick={() => onNavigate("roles")}><SlidersHorizontal /> Compare role access</Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function MetricTile({ label, value, sub, icon: Icon, tone = "default", onClick }: {
  label: string; value: ReactNode; sub?: string; icon: React.ComponentType<{ className?: string }>;
  tone?: "default" | "violet"; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick}
      className="group flex items-center gap-3 rounded-xl border border-border bg-surface px-4 py-4 text-left transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-px hover:border-border-strong hover:shadow-xs focus-visible:ring-[3px] focus-visible:ring-ring/40">
      <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", tone === "violet" ? "bg-violet-bg text-violet" : "bg-info-bg text-info")}>
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">{label}</span>
        <span className="block font-display text-xl font-semibold tabular-nums leading-tight text-ink">{value}</span>
        {sub ? <span className="block truncate text-xs text-ink-muted">{sub}</span> : null}
      </span>
      <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-ink-muted/50 transition-transform group-hover:translate-x-0.5" aria-hidden />
    </button>
  );
}

function SignalRow({ icon: Icon, label, value, note, tone, onClick }: {
  icon: React.ComponentType<{ className?: string }>; label: string; value: number; note: string;
  tone: "good" | "warning" | "info" | "neutral"; onClick: () => void;
}) {
  const toneCls = { good: "bg-success-bg text-success", warning: "bg-warning-bg text-warning", info: "bg-info-bg text-info", neutral: "bg-muted text-ink-muted" }[tone];
  return (
    <button type="button" onClick={onClick}
      className="flex items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5 text-left transition-colors hover:bg-surface-sunken focus-visible:ring-[3px] focus-visible:ring-ring/40">
      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", toneCls)}><Icon className="h-4 w-4" aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{label}</span>
        <span className="block truncate text-[11px] text-ink-muted">{note}</span>
      </span>
      <span className="font-display text-lg font-semibold tabular-nums text-ink">{value}</span>
    </button>
  );
}

// ── roles workspace ───────────────────────────────────────────────────────────
type RoleView = "levels" | "advanced" | "matrix" | "members";

export function RolesWorkspace({ onManageMembers, openCreate }: { onManageMembers: () => void; openCreate?: number }) {
  const queryClient = useQueryClient();
  const q = useApiQuery<AccessDTO>(["admin", "access"], "/admin/access");
  const membersQ = useApiQuery<{ items: MemberRow[] }>(["admin", "members"], "/admin/members");
  const { permMut, matrixMut } = useAccessMutations();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "system" | "custom" | "mine">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<RoleView>("levels");
  const [createOpen, setCreateOpen] = useState(!!openCreate);
  // Open the create dialog when the parent signals (quick action) — adjusted
  // during render rather than in an effect to avoid a cascading render.
  const [lastOpenSignal, setLastOpenSignal] = useState(openCreate);
  if (openCreate !== lastOpenSignal) {
    setLastOpenSignal(openCreate);
    if (openCreate) setCreateOpen(true);
  }
  const [renameOpen, setRenameOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);

  const d = q.data;
  const roles = d?.roles ?? [];
  const role = roles.find((r) => r.id === selectedId) ?? roles[0] ?? null;
  const canManage = d?.canManage ?? false;
  const catalogue = d?.permissions ?? [];
  const modulesOnCount = (r: AccessRole) => modulesOn(r);
  const filtered = useMemo(() => roles.filter((r) => {
    const matches = `${r.name} ${r.key} ${r.description ?? ""}`.toLowerCase().includes(search.toLowerCase().trim());
    if (!matches) return false;
    if (filter === "system") return r.isSystem;
    if (filter === "custom") return !r.isSystem;
    if (filter === "mine") return r.heldByYou;
    return true;
  }), [roles, search, filter]);

  function togglePerm(target: AccessRole, permKey: string) {
    if (!canManage || target.key === "owner") return;
    const next = hasPerm(target, permKey)
      ? target.permissions.filter((p) => p !== permKey)
      : [...target.permissions, permKey];
    permMut.mutate({ roleId: target.id, permissions: next });
  }

  if (q.isLoading) return <LoadingBlock label="Loading roles…" />;
  if (q.error) return <ErrorBlock error={q.error} />;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search roles…"
              aria-label="Search roles" className="h-9 w-full pl-9 sm:w-60" />
          </div>
          <div className="flex rounded-lg border border-border bg-surface-sunken p-0.5" role="group" aria-label="Filter roles">
            {(["all", "system", "custom", "mine"] as const).map((f) => (
              <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
                className={cn("rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40",
                  filter === f ? "bg-surface text-ink shadow-xs" : "text-ink-muted hover:text-ink")}>
                {f === "mine" ? "Yours" : f}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setView("matrix")}><SlidersHorizontal /> Compare</Button>
          <Button size="sm" disabled={!canManage} onClick={() => setCreateOpen(true)}><Plus /> New role</Button>
        </div>
      </div>

      {!canManage ? (
        <Alert className="border-info/20 bg-info-bg">
          <Lock /><AlertTitle>View-only access</AlertTitle>
          <AlertDescription>Reviewing roles requires “View administration”. Editing requires <code className="font-mono">admin.manage</code> — ask an Owner to grant it.</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-[290px_minmax(0,1fr)]">
        <Card className="gap-0 overflow-hidden border-border bg-surface py-0">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">Roles</p>
            <Badge variant="secondary" className="tabular-nums">{filtered.length}</Badge>
          </div>
          <div className="max-h-[260px] space-y-1.5 overflow-y-auto p-2 scroll-slim xl:max-h-[min(70vh,760px)]" role="listbox" aria-label="Roles">
            {!filtered.length ? <p className="px-3 py-6 text-center text-sm text-ink-muted">No roles match.</p> : null}
            {filtered.map((r) => {
              const active = role?.id === r.id;
              return (
                <button key={r.id} type="button" role="option" aria-selected={active} onClick={() => setSelectedId(r.id)}
                  className={cn("w-full rounded-lg border px-3 py-2.5 text-left transition-[border-color,background-color] duration-150 focus-visible:ring-[3px] focus-visible:ring-ring/40",
                    active ? "border-primary/40 bg-primary/5" : "border-transparent hover:border-border hover:bg-surface-sunken")}>
                  <span className="flex items-start gap-2.5">
                    <span className={cn("mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                      r.key === "owner" ? "bg-warning-bg text-warning" : active ? "bg-primary text-primary-foreground" : "bg-muted text-ink-muted")}>
                      <ShieldCheck className="h-4 w-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-ink">{r.name}</span>
                        {r.heldByYou ? <Badge variant="outline" className="text-[9px]">You</Badge> : null}
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-muted">{r.key}</span>
                      <span className="mt-1.5 flex items-center gap-2">
                        <span className={cn("rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide", r.key === "owner" ? "bg-warning-bg text-warning" : "bg-muted text-ink-muted")}>
                          {r.key === "owner" ? "Full access" : `${modulesOnCount(r)} modules`}
                        </span>
                        <span className="text-[10px] text-ink-muted">{r.memberCount} member{r.memberCount === 1 ? "" : "s"}</span>
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </Card>

        {role ? (
          <Card className="gap-0 overflow-hidden border-border bg-surface py-0">
            <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-semibold tracking-[-0.01em] text-ink">{role.name}</h2>
                  <Badge variant="outline" className={cn("text-[10px]", role.isSystem ? "text-ink-muted" : "border-transparent bg-success-bg text-success")}>
                    {role.isSystem ? "System" : "Custom"}
                  </Badge>
                  {role.heldByYou ? <Badge variant="outline" className="text-[10px]">Your role</Badge> : null}
                </div>
                <p className="mt-1 font-mono text-[11px] text-ink-muted">{role.key}</p>
                {role.description ? <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-ink-secondary">{role.description}</p> : null}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button variant="outline" size="sm" disabled={!canManage} onClick={() => setRenameOpen(true)} aria-label={`Edit ${role.name}`}><Pencil className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Edit</span></Button>
                <Button variant="outline" size="sm" disabled={!canManage} onClick={() => setDupOpen(true)} aria-label={`Duplicate ${role.name}`}><Copy className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Duplicate</span></Button>
                {!role.isSystem ? (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="outline" size="sm" className="text-danger hover:text-danger" disabled={!canManage} aria-label={`Delete ${role.name}`}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete “{role.name}”?</AlertDialogTitle>
                        <AlertDialogDescription>Removes its module levels and {role.permissions.length} advanced grant{role.permissions.length === 1 ? "" : "s"}. Roles still assigned to members cannot be deleted.</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <DeleteRoleButton roleId={role.id} onDeleted={() => { setSelectedId(null); }} />
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap gap-1 border-b border-border px-5 py-2.5" role="tablist" aria-label="Role settings">
              {([
                ["levels", "Access levels"], ["advanced", "Advanced grants"],
                ["matrix", "Permissions matrix"], ["members", `Members · ${role.memberCount}`],
              ] as [RoleView, string][]).map(([value, label]) => (
                <button key={value} type="button" role="tab" aria-selected={view === value} onClick={() => setView(value)}
                  className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40",
                    view === value ? "bg-primary/10 text-primary" : "text-ink-muted hover:bg-surface-sunken hover:text-ink")}>
                  {label}
                </button>
              ))}
            </div>

            <CardContent className="space-y-4 p-5">
              {role.key === "owner" ? (
                <Alert className="border-warning/30 bg-warning-bg">
                  <Lock /><AlertTitle>Full access by design</AlertTitle>
                  <AlertDescription>Owner always holds every module at DELETE. Duplicate the role to create an editable copy.</AlertDescription>
                </Alert>
              ) : null}

              {view === "levels" ? (
                <LevelsEditor key={role.id} role={role} modules={d!.modules} canManage={!!canManage}
                  saving={matrixMut.isPending}
                  onSave={(accessMatrix) => matrixMut.mutate({ roleId: role.id, accessMatrix })} />
              ) : view === "advanced" ? (
                <AdvancedGrants role={role} catalogue={catalogue} canManage={!!canManage}
                  pending={permMut.isPending} onToggle={(key) => togglePerm(role, key)} />
              ) : view === "matrix" ? (
                <PermissionMatrix roles={roles} catalogue={catalogue} canManage={!!canManage}
                  pending={permMut.isPending} onToggle={togglePerm} onSelect={(id) => { setSelectedId(id); setView("advanced"); }} />
              ) : (
                <RoleMembers role={role} members={membersQ.data?.items ?? []} loading={membersQ.isLoading}
                  onManage={() => onManageMembers()} canManage={!!canManage} />
              )}
            </CardContent>
          </Card>
        ) : (
          <Card className="py-12"><EmptyState icon={ShieldCheck} title="No roles yet" description="Create a role to define access." action={<Button disabled={!canManage} onClick={() => setCreateOpen(true)}><Plus /> New role</Button>} /></Card>
        )}
      </div>

      {createOpen ? <NewRoleDialog roles={roles} catalogue={catalogue} onClose={() => setCreateOpen(false)} onCreated={(id) => { setSelectedId(id); setCreateOpen(false); }} /> : null}
      {renameOpen && role ? <EditRoleDialog role={role} onClose={() => setRenameOpen(false)} /> : null}
      {dupOpen && role ? <DuplicateRoleDialog role={role} onClose={() => setDupOpen(false)} onCreated={(id) => { setSelectedId(id); setDupOpen(false); }} /> : null}
    </div>
  );
}

// ── module level editor ───────────────────────────────────────────────────────
function LevelsEditor({ role, modules, canManage, saving, onSave }: {
  role: AccessRole; modules: MatrixModule[]; canManage: boolean; saving: boolean;
  onSave: (m: Record<string, number>) => void;
}) {
  const locked = role.key === "owner";
  const saved = JSON.stringify(Object.fromEntries(Object.entries(role.accessMatrix ?? {}).filter(([, v]) => Number(v) > 0)));
  const [draft, setDraft] = useState<Record<string, number>>(() => JSON.parse(saved));
  // Re-sync the draft when the saved matrix changes underneath us (another
  // admin saved, or the role switched) — adjusted during render, not an effect.
  const [lastSaved, setLastSaved] = useState(saved);
  if (lastSaved !== saved) {
    setLastSaved(saved);
    setDraft(JSON.parse(saved));
  }
  const current = JSON.stringify(Object.fromEntries(Object.entries(draft).filter(([, v]) => Number(v) > 0)));
  const dirty = current !== saved;
  const editable = canManage && !locked && !saving;
  const [query, setQuery] = useState("");

  const groups = useMemo(() => GROUP_ORDER.map((g) => ({
    key: g,
    items: modules.filter((m) => (m.group ?? "system") === g && `${m.label} ${m.key}`.toLowerCase().includes(query.toLowerCase().trim())),
  })).filter((g) => g.items.length), [modules, query]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-ink-muted">
          Levels stack — each includes everything below it. Changing a level rewrites the role’s effective permissions
          for the app, API and Shepherd on the next request.
        </p>
        <div className="relative shrink-0">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter modules…" aria-label="Filter modules"
            className="h-8 w-full pl-8 text-xs sm:w-48" />
        </div>
      </div>

      <div className="max-h-[min(62vh,620px)] space-y-4 overflow-y-auto pr-1 scroll-slim">
        {groups.map((g) => (
          <div key={g.key}>
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">{GROUP_LABELS[g.key] ?? g.key}</p>
            <div className="space-y-1.5">
              {g.items.map((mod) => {
                const Icon = MATRIX_ICONS[mod.key] ?? ShieldCheck;
                const level = locked ? 4 : (draft[mod.key] ?? 0);
                return (
                  <div key={mod.key} className={cn("rounded-xl border px-3 py-2.5 transition-colors", level === 0 ? "border-border/60 bg-surface-sunken/60" : "border-border bg-surface")}>
                    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", level > 0 ? "bg-primary/10 text-primary" : "bg-muted text-ink-muted")}>
                          <Icon className="h-4 w-4" aria-hidden />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{mod.label}</p>
                          {mod.hint ? <p className="text-[11px] leading-snug text-ink-muted">{mod.hint}</p> : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-0.5 rounded-lg border border-border bg-surface-sunken p-0.5" role="radiogroup" aria-label={`Access level for ${mod.label}`}>
                        {ACCESS_LEVELS.map((lv) => {
                          const active = level === lv.value;
                          return (
                            <button key={lv.value} type="button" role="radio" aria-checked={active} title={lv.description}
                              disabled={!editable} onClick={() => setDraft((prev) => ({ ...prev, [mod.key]: lv.value }))}
                              className={cn("rounded-md px-2 py-1 text-[10px] font-semibold tracking-wide transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50",
                                active ? levelTone(lv.value) : "text-ink-muted hover:bg-surface hover:text-ink")}>
                              {LEVEL_SHORT[lv.value]}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {locked ? null : (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface pt-3">
          <span className={cn("mr-auto text-xs", dirty ? "font-medium text-warning" : "text-ink-muted")}>
            {dirty ? "Unsaved changes — saved levels apply on members’ next request." : "All changes saved."}
          </span>
          <Button variant="ghost" size="sm" disabled={!editable || !dirty} onClick={() => setDraft(JSON.parse(saved))}><RotateCcw /> Discard</Button>
          <Button size="sm" disabled={!editable || !dirty} onClick={() => onSave(Object.fromEntries(Object.entries(draft).filter(([, v]) => Number(v) > 0)))}>
            <Save /> {saving ? "Saving…" : "Save access levels"}
          </Button>
        </div>
      )}
    </div>
  );
}

// ── advanced grants ───────────────────────────────────────────────────────────
function AdvancedGrants({ role, catalogue, canManage, pending, onToggle }: {
  role: AccessRole; catalogue: CataloguePermission[]; canManage: boolean; pending: boolean;
  onToggle: (key: string) => void;
}) {
  const [query, setQuery] = useState("");
  const groups = useMemo(() => {
    const out = new Map<string, CataloguePermission[]>();
    for (const p of catalogue) {
      if (!`${p.label} ${p.key}`.toLowerCase().includes(query.toLowerCase().trim())) continue;
      if (!out.has(p.module)) out.set(p.module, []);
      out.get(p.module)!.push(p);
    }
    return [...out].sort((a, b) => a[0].localeCompare(b[0]));
  }, [catalogue, query]);

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-sunken/60 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs leading-relaxed text-ink-muted">
          Scoped extras beyond the ladder — verification, approvals, confidential notes, channel sends.
          Keys marked <span className="font-medium text-ink">Access level</span> are owned by a module level.
        </p>
        <div className="relative shrink-0">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter grants…" aria-label="Filter grants"
            className="h-8 w-full pl-8 text-xs sm:w-48" />
        </div>
      </div>
      {groups.map(([module, perms]) => (
        <div key={module}>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">{module}</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {perms.map((p) => {
              const managed = p.managedByMatrix === true;
              const granted = role.key === "owner" || hasPerm(role, p.key);
              return (
                <div key={p.key} className={cn("flex items-center justify-between gap-3 rounded-lg border px-3 py-2", managed ? "border-border/60 bg-surface-sunken/50" : "border-border bg-surface")}>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">{p.label}</p>
                    <p className="truncate font-mono text-[10px] text-ink-muted" translate="no">{p.key}</p>
                  </div>
                  {managed ? (
                    <Badge variant="outline" className="shrink-0 text-[9px] text-ink-muted" title="Set this module’s access level instead">By level</Badge>
                  ) : (
                    <button type="button" role="switch" aria-checked={granted} aria-label={`${granted ? "Revoke" : "Grant"} ${p.key}`}
                      disabled={!canManage || role.key === "owner" || pending}
                      onClick={() => onToggle(p.key)}
                      className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50", granted ? "bg-primary" : "bg-muted")}>
                      <span className={cn("absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform", granted ? "translate-x-[18px]" : "translate-x-0.5")} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── permission matrix ─────────────────────────────────────────────────────────
function PermissionMatrix({ roles, catalogue, canManage, pending, onToggle, onSelect }: {
  roles: AccessRole[]; catalogue: CataloguePermission[]; canManage: boolean; pending: boolean;
  onToggle: (role: AccessRole, key: string) => void; onSelect: (id: string) => void;
}) {
  const extras = catalogue.filter((p) => !p.managedByMatrix);
  return (
    <div className="space-y-3">
      <p className="text-xs text-ink-muted">Advanced grants across every role. Ladder-owned keys are set in Access levels and are shown there as a level grid.</p>
      <div className="max-h-[min(62vh,620px)] overflow-auto rounded-xl border border-border scroll-slim">
        <Table>
          <TableHeader>
            <TableRow className="bg-surface-sunken/60">
              <TableHead className="sticky left-0 z-10 min-w-48 bg-surface-sunken/60 text-[11px]">Advanced grant</TableHead>
              {roles.map((r) => <TableHead key={r.id} className="min-w-20 text-center text-[10px] leading-tight">{r.name}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...new Set(extras.map((p) => p.module))].map((module) => (
              <Fragment key={module}>
                <TableRow className="bg-surface-sunken/40"><TableCell colSpan={roles.length + 1} className="py-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">{module}</TableCell></TableRow>
                {extras.filter((p) => p.module === module).map((p) => (
                  <TableRow key={p.key} className="hover:bg-surface-sunken/40">
                    <TableCell className="sticky left-0 z-10 bg-surface">
                      <span className="block truncate text-xs font-medium text-ink">{p.label}</span>
                      <span className="block truncate font-mono text-[9px] text-ink-muted" translate="no">{p.key}</span>
                    </TableCell>
                    {roles.map((r) => {
                      const has = hasPerm(r, p.key);
                      const editable = canManage && r.key !== "owner";
                      return (
                        <TableCell key={r.id} className="text-center">
                          <button type="button" disabled={!editable || pending} onClick={() => onToggle(r, p.key)}
                            aria-label={`${has ? "Revoke" : "Grant"} ${p.key} for ${r.name}`}
                            className={cn("mx-auto flex h-6 w-6 items-center justify-center rounded-md transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed", "hover:bg-accent")}>
                            {has ? <Check className="h-3.5 w-3.5 text-success" aria-hidden /> : <span className="text-ink-muted/40">—</span>}
                          </button>
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </div>
      <Button variant="ghost" size="sm" onClick={() => roles.length && onSelect(roles[0].id)}>Open a role’s grants <ChevronRight /></Button>
    </div>
  );
}

// ── members of a role ─────────────────────────────────────────────────────────
function RoleMembers({ role, members, loading, onManage, canManage }: {
  role: AccessRole; members: MemberRow[]; loading: boolean; onManage: () => void; canManage: boolean;
}) {
  const assigned = members.filter((m) => m.roles.some((r) => r.id === role.id));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-ink-muted">{assigned.length} member{assigned.length === 1 ? "" : "s"} hold this role. Roles stack — a member’s effective access is the union of all their roles.</p>
        <Button variant="outline" size="sm" disabled={!canManage} onClick={onManage}><UsersIcon /> Manage in Members</Button>
      </div>
      {loading ? <LoadingBlock /> : !assigned.length ? <EmptyState icon={UserRound} title="No members assigned" description="Assign this role from the Members workspace." /> : (
        <div className="overflow-hidden rounded-xl border border-border">
          <Table>
            <TableBody>
              {assigned.map((m) => (
                <TableRow key={m.membershipId}>
                  <TableCell><div className="flex items-center gap-2.5"><PersonAvatar name={m.name} className="h-8 w-8" /><div className="min-w-0"><p className="truncate text-sm font-medium text-ink">{m.name}</p><p className="truncate text-xs text-ink-muted">{m.email}</p></div></div></TableCell>
                  <TableCell><StatusBadge status={m.status} /></TableCell>
                  <TableCell className="whitespace-nowrap text-xs tabular-nums text-ink-muted">{m.lastLoginAt ? fmtDateTime(m.lastLoginAt) : "Never"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

// ── role dialogs ──────────────────────────────────────────────────────────────
function NewRoleDialog({ roles, catalogue, onClose, onCreated }: {
  roles: AccessRole[]; catalogue: CataloguePermission[]; onClose: () => void; onCreated: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [startFrom, setStartFrom] = useState("blank");
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    try {
      const template = roles.find((r) => r.id === startFrom);
      const permissions = template
        ? template.permissions.includes("*")
          ? catalogue.filter((p) => p.managedByMatrix !== true).map((p) => p.key)
          : template.permissions
        : [];
      const accessMatrix = template
        ? template.key === "owner"
          ? Object.fromEntries(Object.keys(template.accessMatrix ?? {}).map((k) => [k, 4]))
          : (template.accessMatrix ?? {})
        : {};
      const res = await api.post<{ id: string; name: string }>("/admin/roles", { name, description, permissions, accessMatrix });
      toast.success(`Role “${res.name}” created. Set its access levels next.`);
      queryClient.invalidateQueries({ queryKey: ["admin", "access"] });
      refreshSession();
      onCreated(res.id);
    } catch (err) { toast.error(errMsg(err)); } finally { setPending(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Create a role</DialogTitle>
          <DialogDescription>Start blank or copy an existing role. Access levels are editable immediately after creation.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-role-name">Role name</Label>
            <Input id="new-role-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Worship Team" autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-role-desc">Description <span className="font-normal text-ink-muted">(optional)</span></Label>
            <Input id="new-role-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this role for?" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-role-from">Start from</Label>
            <select id="new-role-from" value={startFrom} onChange={(e) => setStartFrom(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-ink focus-visible:ring-[3px] focus-visible:ring-ring/40">
              <option value="blank">Blank — no access</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}{r.isSystem ? " (system)" : ""}</option>)}
            </select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={name.trim().length < 2 || pending} onClick={submit}>{pending ? "Creating…" : "Create role"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditRoleDialog({ role, onClose }: { role: AccessRole; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(role.name);
  const [description, setDescription] = useState(role.description ?? "");
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    try {
      await api.patch(`/admin/roles/${role.id}`, { name, description });
      toast.success("Role updated.");
      queryClient.invalidateQueries({ queryKey: ["admin", "access"] });
      refreshSession();
      onClose();
    } catch (err) { toast.error(errMsg(err)); } finally { setPending(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit “{role.name}”</DialogTitle>
          <DialogDescription>Display name and description only — the key <span className="font-mono" translate="no">{role.key}</span> stays stable.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5"><Label htmlFor="edit-role-name">Role name</Label><Input id="edit-role-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="edit-role-desc">Description</Label><Textarea id="edit-role-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={name.trim().length < 2 || pending} onClick={submit}>{pending ? "Saving…" : "Save changes"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DuplicateRoleDialog({ role, onClose, onCreated }: { role: AccessRole; onClose: () => void; onCreated: (id: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(`${role.name} (copy)`);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    try {
      const res = await api.post<{ id: string; name: string }>(`/admin/roles/${role.id}/duplicate`, { name });
      toast.success(`Copied to “${res.name}” — customize it now.`);
      queryClient.invalidateQueries({ queryKey: ["admin", "access"] });
      onCreated(res.id);
    } catch (err) { toast.error(errMsg(err)); } finally { setPending(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Duplicate “{role.name}”</DialogTitle>
          <DialogDescription>Creates an editable role with the same module levels{role.permissions.length ? ` and ${role.permissions.length} advanced grant${role.permissions.length === 1 ? "" : "s"}` : ""}.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5"><Label htmlFor="dup-role-name">New role name</Label><Input id="dup-role-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={name.trim().length < 2 || pending} onClick={submit}>{pending ? "Copying…" : "Duplicate"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteRoleButton({ roleId, onDeleted }: { roleId: string; onDeleted: () => void }) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  return (
    <Button variant="destructive" disabled={pending} onClick={async () => {
      setPending(true);
      try {
        await api.del(`/admin/roles/${roleId}`);
        toast.success("Role deleted.");
        queryClient.invalidateQueries({ queryKey: ["admin", "access"] });
        refreshSession();
        onDeleted();
      } catch (err) { toast.error(errMsg(err)); setPending(false); }
    }}>{pending ? "Deleting…" : "Delete role"}</Button>
  );
}

// ── members workspace ─────────────────────────────────────────────────────────
export function MembersWorkspace({ user, openAdd }: { user: SessionUser; openAdd?: number }) {
  const queryClient = useQueryClient();
  const accessQ = useApiQuery<AccessDTO>(["admin", "access"], "/admin/access");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "invited" | "disabled">("all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [rolesFor, setRolesFor] = useState<MemberRow | null>(null);
  const [addOpen, setAddOpen] = useState(!!openAdd);
  const [resetFor, setResetFor] = useState<MemberRow | null>(null);
  const [lastAddSignal, setLastAddSignal] = useState(openAdd);
  if (openAdd !== lastAddSignal) {
    setLastAddSignal(openAdd);
    if (openAdd) setAddOpen(true);
  }

  useEffect(() => { const t = setTimeout(() => setDebounced(search), 300); return () => clearTimeout(t); }, [search]);

  const membersQ = useApiQuery<{ items: MemberRow[] }>(["admin", "members", debounced],
    `/admin/members${qs({ search: debounced || undefined })}`, { placeholderData: (prev) => prev });

  const canManage = accessQ.data?.canManage ?? false;
  const roles = accessQ.data?.roles ?? [];
  const items = (membersQ.data?.items ?? []).filter((m) =>
    (status === "all" || m.status === status) && (roleFilter === "all" || m.roles.some((r) => r.id === roleFilter)));

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["admin", "members"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "access"] });
  };
  const statusMut = useMutation({
    mutationFn: (v: { membershipId: string; status: string }) => api.patch(`/admin/members/${v.membershipId}/status`, { status: v.status }),
    onSuccess: (_r, v) => {
      toast.success(v.status === "active" ? "Access restored." : "Access disabled — sign-ins are blocked immediately.");
      invalidate(); refreshSession();
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  // Re-send a pending invite: new one-time link (the old one stops working).
  // When SMTP isn't configured the link goes to the clipboard instead.
  async function resendInvite(m: MemberRow) {
    try {
      const r = await api.post<{ link: string; delivered: boolean }>(`/admin/members/${m.membershipId}/resend-invite`, {});
      if (r.delivered) {
        toast.success(`Invite re-emailed to ${m.email}.`);
      } else {
        try {
          await navigator.clipboard.writeText(r.link);
          toast.info("Email not configured — new invite link copied to your clipboard.");
        } catch {
          toast.error("Email not configured and the clipboard is unavailable — try again.");
        }
      }
      invalidate();
    } catch (err) {
      toast.error(errMsg(err));
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MiniStat label="Accounts" value={accessQ.data?.counts.userCount ?? 0} />
        <MiniStat label="Active" value={(membersQ.data?.items ?? []).filter((m) => m.status === "active").length} tone="success" />
        <MiniStat label="Invited" value={(membersQ.data?.items ?? []).filter((m) => m.status === "invited").length} tone="warning" />
        <MiniStat label="Disabled" value={(membersQ.data?.items ?? []).filter((m) => m.status === "disabled").length} tone="warning" />
      </div>

      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or email…" aria-label="Search members" className="h-9 w-full pl-9 sm:w-64" />
          </div>
          <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}
            className="h-9 rounded-md border border-input bg-background px-3 text-xs text-ink focus-visible:ring-[3px] focus-visible:ring-ring/40">
            <option value="all">All statuses</option><option value="active">Active</option><option value="invited">Invited</option><option value="disabled">Disabled</option>
          </select>
          <select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}
            className="h-9 max-w-44 rounded-md border border-input bg-background px-3 text-xs text-ink focus-visible:ring-[3px] focus-visible:ring-ring/40">
            <option value="all">All roles</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <span className="text-xs tabular-nums text-ink-muted">{items.length} shown</span>
        </div>
        <Button size="sm" disabled={!canManage} onClick={() => setAddOpen(true)}><UserPlus /> Add member</Button>
      </div>

      {!canManage ? <Alert className="border-info/20 bg-info-bg"><Lock /><AlertTitle>View-only access</AlertTitle><AlertDescription>Changes require <code className="font-mono">admin.manage</code>.</AlertDescription></Alert> : null}

      {membersQ.isLoading ? <LoadingBlock /> : membersQ.error ? <ErrorBlock error={membersQ.error} /> : !items.length ? (
        <EmptyState icon={UsersIcon} title="No members match" description="Try a different search or filter, or add a member account." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <Table>
            <TableHeader><TableRow className="bg-surface-sunken/50">
              <TableHead className="text-[11px]">Member</TableHead><TableHead className="text-[11px]">Roles</TableHead>
              <TableHead className="text-[11px]">Last sign-in</TableHead><TableHead className="text-[11px]">Status</TableHead>
              <TableHead className="text-right text-[11px]">Actions</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {items.map((m) => (
                <TableRow key={m.membershipId} className="hover:bg-surface-sunken/40">
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <PersonAvatar name={m.name} className="h-8 w-8 shrink-0" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink">{m.name}</p>
                        <p className="truncate text-xs text-ink-muted">{m.email}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {m.roles.slice(0, 2).map((r) => <Badge key={r.id} variant="outline" className="text-[10px] font-normal">{r.name}</Badge>)}
                      {m.roles.length > 2 ? <Badge variant="secondary" className="text-[10px]">+{m.roles.length - 2}</Badge> : null}
                      {!m.roles.length ? <span className="text-xs text-warning">No roles</span> : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs tabular-nums text-ink-muted">{m.lastLoginAt ? fmtDateTime(m.lastLoginAt) : "Never"}</TableCell>
                  <TableCell><StatusBadge status={m.status} /></TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8" disabled={!canManage} aria-label={`Actions for ${m.name}`}><ChevronDown className="h-4 w-4" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        <DropdownMenuLabel className="truncate">{m.name}</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => setRolesFor(m)}><ShieldCheck className="h-4 w-4" /> Assign roles</DropdownMenuItem>
                        {m.status === "invited" ? (
                          <DropdownMenuItem onClick={() => void resendInvite(m)}><Mail className="h-4 w-4" /> Resend invite</DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onClick={() => setResetFor(m)}><KeyRound className="h-4 w-4" /> Reset password</DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        {m.status === "active" ? (
                          <DropdownMenuItem disabled={m.membershipId === user.membershipId} className="text-danger"
                            onSelect={() => statusMut.mutate({ membershipId: m.membershipId, status: "disabled" })}>
                            <Lock className="h-4 w-4" /> Disable access
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => statusMut.mutate({ membershipId: m.membershipId, status: "active" })}>
                            <Check className="h-4 w-4" /> Enable access
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {rolesFor ? <ManageRolesDialog key={rolesFor.membershipId} member={rolesFor} roles={roles} onClose={() => { setRolesFor(null); invalidate(); }} /> : null}
      {addOpen ? <AddUserDialog roles={roles} onClose={() => setAddOpen(false)} onCreated={() => { setAddOpen(false); invalidate(); refreshSession(); }} onRefresh={() => { invalidate(); refreshSession(); }} /> : null}
      <ResetPasswordDialog member={resetFor} onClose={() => setResetFor(null)} />
    </div>
  );
}

function MiniStat({ label, value, tone = "default" }: { label: string; value: number; tone?: "default" | "success" | "warning" }) {
  return (
    <div className="rounded-xl border border-border bg-surface px-4 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-muted">{label}</p>
      <p className={cn("mt-1 font-display text-xl font-semibold tabular-nums", tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : "text-ink")}>{value}</p>
    </div>
  );
}

function RoleCheckList({ roles, selected, onToggle }: { roles: AccessRole[]; selected: Set<string>; onToggle: (id: string) => void }) {
  return (
    <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border p-2 scroll-slim" role="group" aria-label="Roles">
      {roles.map((r) => (
        <label key={r.id} className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 hover:bg-surface-sunken">
          <Checkbox checked={selected.has(r.id)} onCheckedChange={() => onToggle(r.id)} className="mt-0.5" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-ink">{r.name}</span>
              <Badge variant="outline" className="text-[9px] text-ink-muted">{r.isSystem ? "System" : "Custom"}</Badge>
              {r.key === "owner" ? <Badge variant="outline" className="border-warning/40 text-[9px] text-warning">Full access</Badge> : null}
            </span>
            <span className="block truncate text-[10px] text-ink-muted">{r.key} · {r.memberCount} assigned</span>
          </span>
        </label>
      ))}
    </div>
  );
}

function ManageRolesDialog({ member, roles, onClose }: { member: MemberRow; roles: AccessRole[]; onClose: () => void }) {
  const [selected, setSelected] = useState<Set<string>>(new Set(member.roles.map((r) => r.id)));
  const [saving, setSaving] = useState(false);
  function toggle(id: string) { setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; }); }
  async function save() {
    setSaving(true);
    try {
      const current = new Set(member.roles.map((r) => r.id));
      for (const id of [...selected].filter((id) => !current.has(id))) await api.post(`/admin/members/${member.membershipId}/roles`, { roleId: id });
      for (const id of [...current].filter((id) => !selected.has(id))) await api.del(`/admin/members/${member.membershipId}/roles/${id}`);
      toast.success(`Roles updated for ${member.name}.`);
      refreshSession(); onClose();
    } catch (err) { toast.error(errMsg(err)); } finally { setSaving(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Roles for {member.name}</DialogTitle>
          <DialogDescription>{member.email} — changes take effect on their next request and are audited.</DialogDescription>
        </DialogHeader>
        <RoleCheckList roles={roles} selected={selected} onToggle={toggle} />
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={saving} onClick={save}>{saving ? "Saving…" : "Save roles"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddUserDialog({ roles, onClose, onCreated, onRefresh }: { roles: AccessRole[]; onClose: () => void; onCreated: () => void; onRefresh?: () => void }) {
  const [mode, setMode] = useState<"existing" | "new" | "invite" | "directory">("existing");
  const [personSearch, setPersonSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [birthdate, setBirthdate] = useState(""); // yyyy-mm-dd
  const [weddingAnniversary, setWeddingAnniversary] = useState(""); // yyyy-mm-dd
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [parish, setParish] = useState("");
  const [password, setPassword] = useState(randomPassword());
  const [roleIds, setRoleIds] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [inviteResult, setInviteResult] = useState<{ link: string; delivered: boolean } | null>(null);
  const [joinResult, setJoinResult] = useState<{ link: string } | null>(null);
  const [joinLabel, setJoinLabel] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebounced(personSearch), 300); return () => clearTimeout(t); }, [personSearch]);
  const peopleQ = useApiQuery<Paged<PersonListItem>>(["admin", "person-search", debounced], `/people${qs({ search: debounced, pageSize: 8 })}`,
    { enabled: mode === "existing" && debounced.trim().length >= 2 });
  function toggleRole(id: string) { setRoleIds((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; }); }
  async function submit() {
    setPending(true);
    try {
      if (mode === "directory") {
        // Shareable, not email-targeted: one link posted in a WhatsApp group
        // or bulletin. Visitors add themselves to People (as guests) — no
        // portal account, membership, or password is created.
        const r = await api.post<{ link: string; expiresAt: string | null }>("/admin/members/directory-invites", {
          label: joinLabel.trim() || undefined,
        });
        setJoinResult({ link: r.link });
        toast.success("Join link ready — copy and share it.");
        onRefresh?.();
        return;
      }
      if (mode === "invite") {
        // Email invite: the invitee opens the one-time link and registers
        // themselves (name + password they choose); roles apply on accept.
        // Optional profile fields are forwarded so the invitee can complete them
        // during their one-time registration.
        const r = await api.post<{ link: string; delivered: boolean }>("/admin/members/invites", { 
          email, 
          roleIds: [...roleIds],
          birthdate: birthdate.trim() || undefined,
          weddingAnniversary: weddingAnniversary.trim() || undefined,
          phone: phone.trim() || undefined,
          address: address.trim() || undefined,
          parish: parish.trim() || undefined,
        });
        setInviteResult({ link: r.link, delivered: r.delivered });
        toast.success(r.delivered ? `Invite emailed to ${email}.` : "Invite created — copy the link below.");
        // Stay OPEN on purpose: the result panel holds the copyable link
        // (the no-SMTP path), and the admin dismisses it with "Done".
        onRefresh?.();
        return;
      }
      await api.post("/admin/members", mode === "existing"
        ? { personId, email, password, roleIds: [...roleIds] }
        : { firstName, lastName, email, password, roleIds: [...roleIds] });
      toast.success("Account created — share the temporary password securely."); onCreated();
    } catch (err) { toast.error(errMsg(err)); } finally { setPending(false); }
  }
  const valid = mode === "directory"
    ? true
    : mode === "invite"
      ? email.trim().includes("@") && email.trim().length > 5
      : email.trim().length > 3 && password.length >= 8 && (mode === "existing" ? !!personId : !!firstName.trim());
  const candidates = peopleQ.data?.items ?? [];
  const selectedPerson = candidates.find((p) => p.id === personId);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto scroll-slim sm:max-w-lg">
        <DialogHeader><DialogTitle>Add a member account</DialogTitle><DialogDescription>Create sign-in access directly, invite someone by email to register themselves, or share a public link that adds people to the directory.</DialogDescription></DialogHeader>
        <div className="space-y-4">
          {joinResult ? (
            <div className="space-y-3">
              <Badge variant="outline" className="border-transparent bg-success-bg text-success">
                Join link ready
              </Badge>
              <p className="text-sm text-ink">
                Share this link in a WhatsApp group, bulletin, or flyer. Anyone who opens it can add their details to your People directory — no account is created.
              </p>
              <code className="block break-all rounded-lg border border-border bg-surface-sunken p-3 text-xs text-ink">{joinResult.link}</code>
              <p className="text-xs text-ink-muted">Anyone with the link can submit. Generate a new link and revoke this one if it spreads too far.</p>
              <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(joinResult.link); toast.success("Join link copied."); }}>
                <Copy className="h-4 w-4" aria-hidden /> Copy join link
              </Button>
            </div>
          ) : inviteResult ? (
            <div className="space-y-3">
              <Badge variant="outline" className={cn("border-transparent", inviteResult.delivered ? "bg-success-bg text-success" : "bg-warning-bg text-warning")}>
                {inviteResult.delivered ? "Invite emailed" : "Email not configured — copy the link"}
              </Badge>
              <p className="text-sm text-ink">
                Registration link for <span className="font-medium">{email}</span> — they set their own name and password, then land signed in with the roles you picked.
              </p>
              <code className="block break-all rounded-lg border border-border bg-surface-sunken p-3 text-xs text-ink">{inviteResult.link}</code>
              <p className="text-xs text-ink-muted">The link expires in 7 days and can only be used once. Re-sending from the members list invalidates it.</p>
              <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(inviteResult.link); toast.success("Invite link copied."); }}>
                <Copy className="h-4 w-4" aria-hidden /> Copy invite link
              </Button>
            </div>
          ) : (
            <>
              <RadioGroup value={mode} onValueChange={(v) => { setMode(v as "existing" | "new" | "invite" | "directory"); setInviteResult(null); setJoinResult(null); }} className="flex flex-wrap gap-4">
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="existing" /> Link existing person</label>
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="new" /> Create new person</label>
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="invite" /> Invite by email</label>
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="directory" /> Share a join link</label>
              </RadioGroup>
              {mode === "directory" ? (
                <div className="space-y-3">
                  <p className="rounded-lg border border-border bg-surface-sunken px-3 py-2 text-xs text-ink-muted">
                    A public link you can post in a church WhatsApp group, bulletin, or flyer. Members add their own details (name, phone, birthday, anniversary, address, parish) straight into your People directory. <span className="font-medium text-ink">No portal account is created.</span>
                  </p>
                  <div className="space-y-1.5">
                    <Label htmlFor="join-label">Label <span className="text-ink-muted">(optional — for your reference)</span></Label>
                    <Input id="join-label" value={joinLabel} onChange={(e) => setJoinLabel(e.target.value)} placeholder="e.g. WhatsApp group — December" maxLength={80} />
                  </div>
                </div>
              ) : mode === "invite" ? (
                <div className="space-y-3">
                  <p className="rounded-lg border border-border bg-surface-sunken px-3 py-2 text-xs text-ink-muted">
                    We&apos;ll email a one-time registration link. They fill in their name and choose a password; anything you add below is pre-filled for them (and they can edit it).
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="invite-birthday">Birthday <span className="text-ink-muted">(optional)</span></Label>
                      <Input id="invite-birthday" type="date" value={birthdate} onChange={(e) => setBirthdate(e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="invite-anniversary">Wedding anniversary <span className="text-ink-muted">(optional)</span></Label>
                      <Input id="invite-anniversary" type="date" value={weddingAnniversary} onChange={(e) => setWeddingAnniversary(e.target.value)} />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="invite-phone">Phone <span className="text-ink-muted">(optional)</span></Label>
                    <Input id="invite-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+234 803 555 0199" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="invite-address">Home address <span className="text-ink-muted">(optional)</span></Label>
                    <Input id="invite-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, area, city" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="invite-parish">Parish / Branch <span className="text-ink-muted">(optional)</span></Label>
                    <Input id="invite-parish" value={parish} onChange={(e) => setParish(e.target.value)} placeholder="e.g. Lekki Parish" />
                  </div>
                </div>
              ) : mode === "existing" ? (
                <div className="space-y-2">
                  <Label htmlFor="member-person-search">Find the person</Label>
                  <Input id="member-person-search" value={personSearch} onChange={(e) => setPersonSearch(e.target.value)} placeholder="Start typing a name…" />
                  {debounced.trim().length >= 2 ? (
                    peopleQ.isLoading ? <LoadingBlock label="Searching…" /> : !candidates.length ? (
                      <p className="py-2 text-sm text-ink-muted">No people match — switch to “Create new person”.</p>
                    ) : (
                      <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-border p-1 scroll-slim">
                        {candidates.map((p) => (
                          <button key={p.id} type="button" onClick={() => setPersonId(p.id)}
                            className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-sunken", personId === p.id && "bg-primary/5")}>
                            <span className="min-w-0"><span className="block truncate text-sm font-medium text-ink">{p.firstName} {p.lastName}</span><span className="block truncate text-xs text-ink-muted">{p.email ?? "no email on file"}</span></span>
                            {personId === p.id ? <Check className="h-4 w-4 shrink-0 text-success" aria-hidden /> : null}
                          </button>
                        ))}
                      </div>
                    )
                  ) : <p className="text-xs text-ink-muted">Type at least 2 characters to search the directory.</p>}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5"><Label htmlFor="new-user-first">First name</Label><Input id="new-user-first" value={firstName} onChange={(e) => setFirstName(e.target.value)} /></div>
                  <div className="space-y-1.5"><Label htmlFor="new-user-last">Last name</Label><Input id="new-user-last" value={lastName} onChange={(e) => setLastName(e.target.value)} /></div>
                </div>
              )}
              {mode !== "directory" ? (
                <div className="space-y-1.5"><Label htmlFor="new-user-email">Sign-in email</Label><Input id="new-user-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@church.org" /></div>
              ) : null}
              {mode !== "invite" && mode !== "directory" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="new-user-pw">Temporary password</Label>
                  <div className="flex gap-2"><Input id="new-user-pw" value={password} onChange={(e) => setPassword(e.target.value)} className="font-mono text-xs" /><Button type="button" variant="outline" size="sm" onClick={() => setPassword(randomPassword())}>Generate</Button></div>
                  <p className="text-xs text-ink-muted">Minimum 8 characters. Share it over a secure channel.</p>
                </div>
              ) : null}
              {mode !== "directory" ? (
                <div className="space-y-1.5">
                  <Label>Roles ({roleIds.size} selected)</Label>
                  <RoleCheckList roles={roles} selected={roleIds} onToggle={toggleRole} />
                  {[...roleIds].some((id) => roles.find((r) => r.id === id)?.key === "owner") ? <p className="text-xs text-warning">Careful: Owner grants full access, including role management.</p> : null}
                </div>
              ) : null}
            </>
          )}
        </div>
        <DialogFooter>
          {inviteResult || joinResult ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button disabled={!valid || pending} onClick={submit}>
                {pending
                  ? (mode === "invite" ? "Sending…" : mode === "directory" ? "Creating link…" : "Creating…")
                  : (mode === "invite" ? "Send invite" : mode === "directory" ? "Generate link" : "Create account")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({ member, onClose }: { member: MemberRow | null; onClose: () => void }) {
  const [result, setResult] = useState<{ link: string; emailed: boolean; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastMember, setLastMember] = useState(member);
  if (member !== lastMember) {
    setLastMember(member);
    setResult(null);
  }
  return (
    <Dialog open={!!member} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Reset password for {member?.name}</DialogTitle>
          <DialogDescription>Creates a single-use link valid for 15 minutes, emailed to {member?.email} when email is configured.</DialogDescription></DialogHeader>
        {result ? (
          <div className="space-y-3">
            <Badge variant="outline" className={cn("border-transparent", result.emailed ? "bg-success-bg text-success" : "bg-warning-bg text-warning")}>
              {result.emailed ? "Link emailed" : "Email not configured — copy the link"}
            </Badge>
            <code className="block break-all rounded-lg border border-border bg-surface-sunken p-3 text-xs text-ink">{result.link}</code>
            <p className="text-xs text-ink-muted">Expires {fmtDateTime(result.expiresAt)}. Anyone with this link can set a new password — share it securely.</p>
            <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(result.link); toast.success("Reset link copied."); }}><Copy className="h-4 w-4" aria-hidden /> Copy reset link</Button>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {result ? <Button onClick={onClose}>Done</Button> : (
            <Button disabled={busy} onClick={() => void (async () => {
              if (!member) return; setBusy(true);
              try {
                const r = await api.post<{ link: string; emailed: boolean; expiresAt: string; emailError: string | null }>(`/admin/users/${member.userId}/reset-password`, {});
                setResult(r); toast.success(r.emailed ? "Reset link emailed." : "Reset link created — copy it below.");
              } catch (e) { toast.error(e instanceof Error ? e.message : "Could not create a reset link."); } finally { setBusy(false); }
            })()}><KeyRound className="h-4 w-4" aria-hidden /> {busy ? "Creating…" : "Create reset link"}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── audit workspace ───────────────────────────────────────────────────────────
const AUDIT_PAGE_SIZE = 25;
const ACTION_GROUPS: { key: string; label: string; match: RegExp }[] = [
  { key: "all", label: "All", match: /.*/ },
  { key: "access", label: "Access changes", match: /^(role|member|user|auth|admin)\./ },
  { key: "data", label: "Data changes", match: /^(people|giving|accounting|care|group|event|document|import)\./ },
  { key: "ai", label: "Shepherd", match: /^ai\./ },
];

export function AuditWorkspace() {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [action, setAction] = useState("");
  const [group, setGroup] = useState("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useApiQuery<AuditPage>(["admin", "audit", page, search, action],
    `/audit-log${qs({ page, search: search || undefined, action: action || undefined })}`, { placeholderData: (prev) => prev });
  const integrityQ = useApiQuery<AuditIntegrity>(["admin", "audit", "integrity"], "/audit-log/integrity");
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  const items = (q.data?.items ?? []).filter((a) => (ACTION_GROUPS.find((g) => g.key === group)?.match ?? /.*/).test(a.action));

  return (
    <div className="space-y-4">
      {integrityQ.data ? (
        <div className={cn(
          "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
          integrityQ.data.ok ? "border-success/20 bg-success-bg text-success" : "border-danger/20 bg-danger-bg text-danger",
        )}>
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
          {integrityQ.data.ok
            ? `Audit integrity verified · ${integrityQ.data.checked} chained entries${integrityQ.data.legacy ? ` · ${integrityQ.data.legacy} legacy` : ""}`
            : `Audit integrity FAILED at entry ${integrityQ.data.brokenAt ?? "unknown"} — investigate immediately`}
        </div>
      ) : null}
      <Card className="gap-0 border-border bg-surface py-0">
        <CardContent className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Audit categories">
            {ACTION_GROUPS.map((g) => (
              <button key={g.key} type="button" onClick={() => { setGroup(g.key); setPage(1); }} aria-pressed={group === g.key}
                className={cn("rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/40",
                  group === g.key ? "border-primary/30 bg-primary/10 text-primary" : "border-border text-ink-muted hover:bg-surface-sunken hover:text-ink")}>{g.label}</button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="relative"><Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" aria-hidden />
              <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search actor…" aria-label="Search audit by actor" className="h-9 w-full pl-9 sm:w-48" /></div>
            <Input value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} placeholder="Action, e.g. role.permissions" aria-label="Filter by action" className="h-9 w-full font-mono text-xs sm:w-52" />
          </div>
        </CardContent>
      </Card>

      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} /> : !items.length ? (
        <EmptyState icon={Bot} title="No entries match" description="Every access change and sensitive read is recorded here." />
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          <Table>
            <TableHeader><TableRow className="bg-surface-sunken/50">
              <TableHead className="w-9" /><TableHead className="text-[11px]">Time</TableHead><TableHead className="text-[11px]">Actor</TableHead>
              <TableHead className="text-[11px]">Action</TableHead><TableHead className="text-[11px]">Entity</TableHead><TableHead className="text-[11px]">IP</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {items.map((a) => (
                <Fragment key={a.id}>
                  <TableRow className={cn("hover:bg-surface-sunken/40", openId === a.id && "bg-surface-sunken/60")}>
                    <TableCell>
                      <button type="button" onClick={() => setOpenId(openId === a.id ? null : a.id)} aria-expanded={openId === a.id}
                        aria-label={openId === a.id ? "Collapse details" : "Expand details"}
                        className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40">
                        {openId === a.id ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                      </button>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs tabular-nums text-ink-muted">{fmtDateTime(a.createdAt)}</TableCell>
                    <TableCell><span className="flex items-center gap-1.5 text-sm text-ink">{a.actorType === "system" ? <Bot className="h-3.5 w-3.5 text-ink-muted" aria-hidden /> : null}<span className="truncate">{a.actorLabel ?? "—"}</span></span></TableCell>
                    <TableCell><span className="font-mono text-xs text-ink" translate="no">{a.action}</span></TableCell>
                    <TableCell className="text-xs text-ink-muted">{a.entityType}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-xs text-ink-muted">{a.ip ?? "—"}</TableCell>
                  </TableRow>
                  {openId === a.id ? (
                    <TableRow><TableCell colSpan={6} className="bg-surface-sunken/40">
                      <div className="grid gap-3 py-2 sm:grid-cols-2">
                        {([["Before", a.before], ["After", a.after]] as const).map(([label, value]) => (
                          <div key={label}><p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">{label}</p>
                            <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-surface p-2 text-[11px] text-ink scroll-slim">{pretty(value)}</pre></div>
                        ))}
                      </div>
                    </TableCell></TableRow>
                  ) : null}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="flex items-center justify-between text-xs text-ink-muted">
        <span className="tabular-nums">Page {page} of {pages} · {total} entries</span>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1 || q.isFetching} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
          <Button variant="outline" size="sm" disabled={page >= pages || q.isFetching} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      </div>
    </div>
  );
}
