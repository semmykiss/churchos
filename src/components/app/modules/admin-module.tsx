"use client";
/**
 * Administration — enterprise workspace settings.
 *
 * The access-control surfaces (overview, roles, members, audit) live in
 * components/app/admin/rbac-console.tsx. Everything in this file is the
 * console shell plus the operational tabs (import, integrations, backup,
 * developer tools and organisation settings).
 */
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, qs } from "@/lib/api";
import { ACCESS_LEVELS, fmtDateTime, fmtMoney, type Paged, type PersonListItem, type SessionUser } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  Video, BarChart3, Bot, BookOpen, Building2, CalendarDays, Check, ChevronDown, ChevronRight, Eye, GitBranch, Globe2, HandCoins,
  HandHeart, HeartHandshake, KeyRound, Landmark, LayoutDashboard, Lock, Mail, Megaphone, MessageCircle, type LucideIcon,
  MessageSquare, Plus, Pencil, Copy, ScanLine, Send, Settings, Sparkles, Trash2, RotateCcw, Save,
  ShieldCheck, Upload, UserPlus, Users as UsersIcon, UsersRound, UserRound, Workflow,
  History, Database, Plug, Code2,
} from "lucide-react";
import { uploadOrgLogoFile } from "@/features/documents/api/documents";
import {
  EmptyState, ErrorBlock, LoadingBlock, PageHeader, Section, StatCard, StatusBadge, useApiQuery, type ModuleProps,
} from "@/components/app/shared";
import { BackupTab } from "@/components/app/admin/backup-tab";
import { DeveloperTab } from "@/components/app/admin/developer-tab";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  AuditWorkspace, MembersWorkspace, RolesWorkspace, SecurityOverview,
} from "@/components/app/admin/rbac-console";

// ── local shapes (operational tabs) ──────────────────────────────────────────
interface SettingsDTO {
  org: {
    name: string;
    legalName: string;
    denomination: string;
    foundedYear: number | null;
    headPastorName: string;
    headPastorPhone: string;
    headPastorEmail: string;
    timezone: string;
    currency: string;
    plan: string;
    fiscalYearStartMonth: number;
    primaryCampusName: string | null;
  };
  settings: {
    monthlyBudgetCents?: number | null;
    quietHours?: unknown;
    logoUrl?: string | null;
    logoStorageKey?: string | null;
    pastorCanViewIndividualGiving?: boolean;
    featureCareRadar?: boolean;
    featureBoardReports?: boolean;
    featureSermonStudio?: boolean;
    featureServingAi?: boolean;
    aiAssistantEnabled?: boolean;
    aiAssistantName?: string;
  };
}
interface ImportJob {
  id: string; fileName: string; status: string;
  stats: { rows?: number; valid?: number; duplicates?: number; errors?: { row: number; reason: string }[] } | null;
  createdByName: string; createdAt: string;
}

function errMsg(err: unknown): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Something went wrong.";
}
function pretty(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
/** Ask the app shell to rebuild the session after a settings change. */
function refreshSession() {
  window.dispatchEvent(new Event("chms:session-refresh"));
}

/** Compact label/value cell for the organization snapshot strip. */
function SnapshotItem({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="truncate text-sm font-semibold text-foreground" title={value}>{value || "—"}</p>
      </div>
    </div>
  );
}

type NavItem = {
  key: string;
  label: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
};
const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Access control",
    items: [
      { key: "overview", label: "Overview", hint: "Security posture", icon: LayoutDashboard },
      { key: "roles", label: "Roles & access", hint: "Module levels & grants", icon: ShieldCheck },
      { key: "members", label: "Members", hint: "Accounts & assignments", icon: UsersIcon },
      { key: "audit", label: "Audit trail", hint: "Who changed what", icon: History },
    ],
  },
  {
    label: "Data",
    items: [
      { key: "import", label: "Import", hint: "Stage, commit, roll back", icon: Upload },
      { key: "backup", label: "Data & backup", hint: "Export & restore", icon: Database },
    ],
  },
  {
    label: "Platform",
    items: [
      { key: "integrations", label: "Integrations", hint: "Email & SMS", icon: Plug },
      { key: "developers", label: "Developers", hint: "API & tokens", icon: Code2 },
      { key: "settings", label: "Settings", hint: "Profile & features", icon: Settings },
    ],
  },
];

export default function AdminModule({ user }: ModuleProps) {
  const [tab, setTab] = useState("overview");
  const [createSignal, setCreateSignal] = useState(0);
  const [addSignal, setAddSignal] = useState(0);
  const isOwner = user.roleKeys.includes("owner");
  const active = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.key === tab) ?? NAV_GROUPS[0].items[0];
  const ActiveIcon = active.icon;

  return (
    <div className="space-y-6">
      {/* Masthead */}
      <header className="relative overflow-hidden rounded-2xl border border-border bg-surface px-6 py-6 shadow-xs">
        <div className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-primary/8 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-24 right-32 h-48 w-48 rounded-full bg-violet-bg blur-3xl" aria-hidden />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">Workspace administration</p>
            <h1 className="mt-1.5 font-display text-[30px] font-semibold leading-tight tracking-[-0.03em] text-ink text-balance">Administration</h1>
            <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-ink-secondary">
              One place to define access, manage accounts and review every change. Module levels, advanced grants,
              the API and Shepherd AI all follow the same rules.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="gap-1.5 border-transparent bg-success-bg text-success hover:bg-success-bg">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Changes audited
            </Badge>
            <Button variant="outline" size="sm" onClick={() => setTab("audit")}><History className="h-4 w-4" aria-hidden /> Audit log</Button>
            <Button size="sm" onClick={() => { setCreateSignal((n) => n + 1); setTab("roles"); }}><Plus className="h-4 w-4" aria-hidden /> New role</Button>
          </div>
        </div>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-[236px_minmax(0,1fr)]">
        {/* Section rail */}
        <aside className="h-fit lg:sticky lg:top-4">
          <nav aria-label="Administration sections" className="flex gap-4 overflow-x-auto pb-2 scroll-slim lg:grid lg:gap-5 lg:overflow-visible lg:pb-0">
            {NAV_GROUPS.map((group) => (
              <div key={group.label} className="min-w-max lg:min-w-0">
                <p className="mb-1.5 hidden px-3 text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted lg:block">{group.label}</p>
                <div className="flex gap-1 lg:grid lg:gap-1">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const selected = item.key === tab;
                    return (
                      <button key={item.key} type="button" onClick={() => setTab(item.key)} aria-current={selected ? "page" : undefined}
                        className={cn(
                          "flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-[background-color,color] duration-150 focus-visible:ring-[3px] focus-visible:ring-ring/40 lg:w-full",
                          selected ? "bg-primary/10 text-primary" : "text-ink-secondary hover:bg-surface-sunken hover:text-ink",
                        )}>
                        <Icon className="h-4 w-4 shrink-0" aria-hidden />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{item.label}</span>
                          <span className="hidden truncate text-[10px] text-ink-muted lg:block">{item.hint}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
          <div className="mt-4 hidden rounded-xl border border-border bg-surface-sunken/50 p-3 lg:block">
            <div className="flex items-center gap-2 text-xs font-medium text-ink"><Lock className="h-3.5 w-3.5 text-primary" aria-hidden /> Least privilege</div>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-muted">An OFF module hides the nav, blocks its API and removes its Shepherd tools — for everyone holding that role.</p>
          </div>
        </aside>

        <main id="admin-content" className="min-w-0 space-y-5">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <span>Administration</span><ChevronRight className="h-3 w-3" aria-hidden />
            <span className="font-medium text-ink">{active.label}</span>
            <Badge variant="outline" className="ml-auto gap-1.5 text-[10px] font-normal"><span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden /> Live</Badge>
          </div>

          {tab === "overview" ? (
            <SecurityOverview
              onNavigate={setTab}
              onNewRole={() => { setCreateSignal((n) => n + 1); setTab("roles"); }}
              onAddMember={() => { setAddSignal((n) => n + 1); setTab("members"); }}
            />
          ) : tab === "roles" ? (
            <RolesWorkspace onManageMembers={() => setTab("members")} openCreate={createSignal} />
          ) : tab === "members" ? (
            <MembersWorkspace user={user} openAdd={addSignal} />
          ) : tab === "audit" ? (
            <AuditWorkspace />
          ) : tab === "import" ? (
            <ImportTab />
          ) : tab === "backup" ? (
            <BackupTab user={user} />
          ) : tab === "integrations" ? (
            <IntegrationsTab isOwner={isOwner} />
          ) : tab === "developers" ? (
            <DeveloperTab />
          ) : (
            <SettingsTab isOwner={isOwner} />
          )}

          <div className="flex items-center justify-center gap-2 pt-2 text-[11px] text-ink-muted">
            <ActiveIcon className="h-3.5 w-3.5" aria-hidden />
            <span>Sensitive changes are written to the audit trail with actor, time and source IP.</span>
          </div>
        </main>
      </div>
    </div>
  );
}

// ── operational tabs ─────────────────────────────────────────────────────────
// ── Import ───────────────────────────────────────────────────────────────────
const CSV_HINT = "Expected headers: first_name, last_name, email, phone, birthdate";

function ImportTab() {
  const queryClient = useQueryClient();
  const importsQ = useApiQuery<{ items: ImportJob[] }>(["admin", "imports"], "/admin/imports");

  const [csvText, setCsvText] = useState("");
  const [fileName, setFileName] = useState("");
  const [staged, setStaged] = useState<{ id: string; stats: NonNullable<ImportJob["stats"]> } | null>(null);

  const onFile = (file: File | null) => {
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result ?? ""));
    reader.readAsText(file);
  };

  const stageMut = useMutation({
    mutationFn: () => api.post<{ id: string; stats: NonNullable<ImportJob["stats"]> }>("/admin/imports/stage", { csvText, fileName: fileName || "pasted.csv" }),
    onSuccess: (res) => {
      setStaged(res);
      toast.success(`Analyzed ${res.stats.rows ?? 0} rows — ${res.stats.valid ?? 0} valid, ${res.stats.duplicates ?? 0} duplicate(s).`);
      queryClient.invalidateQueries({ queryKey: ["admin", "imports"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const commitMut = useMutation({
    mutationFn: (id: string) => api.post<{ created: number; duplicates: number }>(`/admin/imports/${id}/commit`),
    onSuccess: (res) => {
      toast.success(`Import committed — created ${res.created}, skipped ${res.duplicates} duplicate(s).`);
      setStaged(null); setCsvText(""); setFileName("");
      queryClient.invalidateQueries({ queryKey: ["admin", "imports"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const rollbackMut = useMutation({
    mutationFn: (id: string) => api.post<{ rolledBack: number }>(`/admin/imports/${id}/rollback`),
    onSuccess: (res) => {
      toast.success(`Rolled back ${res.rolledBack} person(s) created by that import.`);
      queryClient.invalidateQueries({ queryKey: ["admin", "imports"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const jobs = importsQ.data?.items ?? [];
  const within7days = (j: ImportJob) => Date.now() - new Date(j.createdAt).getTime() < 7 * 86400000;

  return (
    <div className="space-y-6">
      <Section title="Stage a CSV" description="Staging only analyzes — nothing is created until you commit.">
        <Card>
          <CardContent className="space-y-3 pt-4">
            <p className="text-xs text-muted-foreground">{CSV_HINT}</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <Input
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => onFile(e.target.files?.[0] ?? null)}
                aria-label="Choose CSV file"
                className="sm:max-w-sm"
              />
              {fileName ? <Badge variant="secondary">{fileName}</Badge> : null}
            </div>
            <Textarea
              rows={5}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={"…or paste CSV here\nfirst_name,last_name,email,phone\nMaria,Lopez,maria@example.com,555-0134"}
              aria-label="Paste CSV text"
              className="font-mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={!csvText.trim() || stageMut.isPending} onClick={() => { setStaged(null); stageMut.mutate(); }}>
                <Upload /> {stageMut.isPending ? "Analyzing…" : "Analyze"}
              </Button>
              {csvText ? <Button variant="ghost" size="sm" onClick={() => { setCsvText(""); setFileName(""); setStaged(null); }}>Clear</Button> : null}
            </div>

            {staged ? (
              <div className="space-y-3 rounded-md border p-3">
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div><p className="text-2xl font-semibold tabular-nums">{staged.stats.rows ?? 0}</p><p className="text-xs text-muted-foreground">Rows</p></div>
                  <div><p className="text-2xl font-semibold tabular-nums text-success">{staged.stats.valid ?? 0}</p><p className="text-xs text-muted-foreground">Valid</p></div>
                  <div><p className="text-2xl font-semibold tabular-nums text-warning">{staged.stats.duplicates ?? 0}</p><p className="text-xs text-muted-foreground">Duplicates</p></div>
                </div>

                {staged.stats.errors?.length ? (
                  <div className="max-h-40 overflow-y-auto scroll-slim rounded border">
                    <Table>
                      <TableHeader><TableRow><TableHead className="w-16">Row</TableHead><TableHead>Problem</TableHead></TableRow></TableHeader>
                      <TableBody>
                        {staged.stats.errors.map((e, i) => (
                          <TableRow key={i}>
                            <TableCell className="tabular-nums">{e.row}</TableCell>
                            <TableCell className="text-sm text-danger">{e.reason}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : <p className="text-xs text-success">No row errors — every row has a name and a way to be contacted.</p>}

                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button disabled={commitMut.isPending || !staged.stats.valid}>
                      {commitMut.isPending ? "Committing…" : "Commit import"}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Commit this import?</AlertDialogTitle>
                      <AlertDialogDescription>
                        {staged.stats.valid} person(s) will be created as guests and tagged with this import batch.
                        Duplicates are skipped. You can roll back within 7 days.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction onClick={() => commitMut.mutate(staged.id)}>Commit</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </Section>

      <Section title="Import history" description="Committed imports can be rolled back for 7 days.">
        {importsQ.isLoading ? <LoadingBlock />
          : importsQ.error ? <ErrorBlock error={importsQ.error} />
          : !jobs.length ? <EmptyState title="No imports yet" />
          : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>File</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Stats</TableHead>
                    <TableHead>By</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead className="text-right">Undo</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {jobs.map((j) => (
                    <TableRow key={j.id}>
                      <TableCell className="max-w-40 truncate font-medium">{j.fileName}</TableCell>
                      <TableCell><StatusBadge status={j.status} /></TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {j.stats ? `${j.stats.rows ?? 0} rows · ${j.stats.valid ?? (j.stats as { created?: number }).created ?? 0} valid · ${j.stats.duplicates ?? 0} dup` : "—"}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">{j.createdByName}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs">{fmtDateTime(j.createdAt)}</TableCell>
                      <TableCell className="text-right">
                        {j.status === "committed" && within7days(j) ? (
                          <Button variant="outline" size="sm" disabled={rollbackMut.isPending} onClick={() => rollbackMut.mutate(j.id)}>
                            <RotateCcw /> Rollback
                          </Button>
                        ) : <span className="text-xs text-muted-foreground">—</span>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
      </Section>
    </div>
  );
}

// ── Settings ─────────────────────────────────────────────────────────────────

// ── Feature flags: AI suite + product surfaces (independent rollback) ───────
const FEATURE_FLAG_DEFS: { key: string; label: string; description: string }[] = [
  { key: "people.crmV2", label: "People CRM (next-gen)", description: "The redesigned People workspace: insights strip, filter builder, virtualized directory, smart lists and data health. The classic view stays one click away and remains the fallback when this is off." },
  { key: "featureCareRadar", label: "Care Radar", description: "Deterministic at-risk member signals with full human review. Giving signals respect the pastor visibility setting above." },
  { key: "featureBoardReports", label: "Board reports", description: "Natural-language board packs, permission-scoped to the requester — aggregates only, every run audited." },
  { key: "featureSermonStudio", label: "Sermon Studio", description: "AI sermon outlines, curated cross-references, illustrations and worship matches from your real song library." },
  // featureServingAi (Smart volunteer scheduling) — commented out (Volunteers module disabled; uncomment to re-enable)
  // { key: "featureServingAi", label: "Smart volunteer scheduling", description: "Deterministic rota engine honoring availability, rest windows and fairness. Drafts require explicit review and send." },
];

function FeatureFlagsCard({ settings, isOwner, onToggle }: { settings: SettingsDTO["settings"] | undefined; isOwner: boolean; onToggle: (key: string, enabled: boolean) => void }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Feature flags (independent rollback)</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {FEATURE_FLAG_DEFS.map((f) => (
          <div key={f.key} className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor={`flag-${f.key}`} className="text-sm font-medium">{f.label}</Label>
              <p className="text-xs text-muted-foreground">{f.description}</p>
            </div>
            <Switch
              id={`flag-${f.key}`}
              checked={settings?.[f.key as keyof SettingsDTO["settings"]] !== false}
              disabled={!isOwner}
              onCheckedChange={(checked) => onToggle(f.key, checked)}
              aria-label={`Toggle ${f.label}`}
            />
          </div>
        ))}
        <p className="text-xs text-muted-foreground">Flags default to ON. Turning one off immediately hides its surfaces and blocks its API/AI tools — data is never deleted.</p>
      </CardContent>
    </Card>
  );
}

function SettingsTab({ isOwner }: { isOwner: boolean }) {
  const queryClient = useQueryClient();
  const q = useApiQuery<SettingsDTO>(["admin", "settings"], "/admin/settings");
  const [budgetAmount, setBudgetAmount] = useState<string>("");

  const org = q.data?.org;
  const settings = q.data?.settings;
  const budgetValue = budgetAmount !== "" ? budgetAmount : settings?.monthlyBudgetCents != null ? String(settings.monthlyBudgetCents / 100) : "";

  const saveMut = useMutation({
    mutationFn: () => api.put("/admin/settings", { settings: { monthlyBudgetCents: Math.round(Number(budgetValue) * 100) } }),
    onSuccess: () => {
      toast.success("Settings saved.");
      setBudgetAmount("");
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
      queryClient.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  // Privacy toggle: pastors see individual giving ONLY when opted in (default off).
  const pastorToggleMut = useMutation({
    mutationFn: (enabled: boolean) => api.put("/admin/settings", { settings: { pastorCanViewIndividualGiving: enabled } }),
    onSuccess: () => {
      toast.success("Pastor giving visibility updated. Takes effect on next sign-in.");
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const flagToggleMut = useMutation({
    mutationFn: ({ key, enabled }: { key: string; enabled: boolean }) => api.put("/admin/settings", { settings: { [key]: enabled } }),
    onSuccess: () => {
      toast.success("Feature flag updated — surfaces update on next page load.");
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  // Shepherd AI church-level rollout toggle (launcher visibility for the whole org).
  const aiToggleMut = useMutation({
    mutationFn: (enabled: boolean) => api.put("/admin/settings", { settings: { aiAssistantEnabled: enabled } }),
    onSuccess: () => {
      toast.success("Shepherd AI setting saved — surfaces update on next page load.");
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  // Shepherd AI display name (defaults to "Shepherd" when blank).
  const [aiNameDraft, setAiNameDraft] = useState<string>("");
  const aiNameValue = aiNameDraft !== "" ? aiNameDraft : settings?.aiAssistantName ?? "";
  const aiNameMut = useMutation({
    mutationFn: () => api.put("/admin/settings", { settings: { aiAssistantName: aiNameValue.trim() } }),
    onSuccess: () => {
      toast.success("Assistant name saved.");
      setAiNameDraft("");
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const quietHours = settings?.quietHours == null ? "Not configured"
    : typeof settings.quietHours === "string" ? settings.quietHours : JSON.stringify(settings.quietHours);

  // ── church profile draft (owner-only writes via PUT /admin/settings) ──
  const [orgDraft, setOrgDraft] = useState({
    name: "",
    legalName: "",
    denomination: "",
    foundedYear: "",
    headPastorName: "",
    headPastorPhone: "",
    headPastorEmail: "",
  });
  const [logoDraft, setLogoDraft] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [logoStorageKey, setLogoStorageKey] = useState<string | null>(null);
  const logoStorageKeyRef = useRef<string | null>(null);
  logoStorageKeyRef.current = logoStorageKey;
  useEffect(() => {
    const o = q.data?.org;
    if (o) {
      setOrgDraft({
        name: o.name ?? "",
        legalName: o.legalName ?? "",
        denomination: o.denomination ?? "",
        foundedYear: o.foundedYear != null ? String(o.foundedYear) : "",
        headPastorName: o.headPastorName ?? "",
        headPastorPhone: o.headPastorPhone ?? "",
        headPastorEmail: o.headPastorEmail ?? "",
      });
    }
  }, [q.data]);

  useEffect(() => {
    setLogoDraft(q.data?.settings?.logoUrl ?? "");
    setLogoStorageKey(q.data?.settings?.logoStorageKey ?? null);
  }, [q.data]);

  const logoDraftRef = useRef(logoDraft);
  logoDraftRef.current = logoDraft;

  const saveProfileMut = useMutation({
    mutationFn: () => api.put("/admin/settings", {
      name: orgDraft.name,
      legalName: orgDraft.legalName || null,
      denomination: orgDraft.denomination || null,
      foundedYear: orgDraft.foundedYear ? Number(orgDraft.foundedYear) : null,
      headPastorName: orgDraft.headPastorName || null,
      headPastorPhone: orgDraft.headPastorPhone || null,
      headPastorEmail: orgDraft.headPastorEmail || null,
      settings: {
        logoStorageKey: logoStorageKeyRef.current ?? null,
        logoUrl: logoStorageKeyRef.current ? null : (logoDraftRef.current.trim() || null),
      },
    }),
    onSuccess: () => {
      toast.success("Church profile saved.");
      setSavingProfile(false);
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
      queryClient.invalidateQueries({ queryKey: ["admin"] });
      window.dispatchEvent(new CustomEvent("chms:branding:refresh"));
      refreshSession();
    },
    onError: (err) => {
      toast.error(errMsg(err));
      setSavingProfile(false);
    },
  });

  async function onLogoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setSavingProfile(true);
    try {
      const logo = await uploadOrgLogoFile(file);
      setLogoStorageKey(logo.storageKey);
      logoStorageKeyRef.current = logo.storageKey;
      setLogoDraft(logo.logoUrl);
      logoDraftRef.current = logo.logoUrl;
      toast.success("Church logo updated.");
      queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
      queryClient.invalidateQueries({ queryKey: ["admin"] });
      window.dispatchEvent(new CustomEvent("chms:branding:refresh"));
      refreshSession();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSavingProfile(false);
      e.target.value = ""; // allow re-selecting the same file
    }
  }

  return (
    <div className="space-y-4">
      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorBlock error={q.error} /> : (
        <>
          {/* Organization snapshot — one calm brand header instead of four stacked stat cards */}
          <Card className="relative overflow-hidden border-border/70 bg-gradient-to-br from-primary/8 via-card to-card">
            <div className="pointer-events-none absolute -right-12 -top-20 h-52 w-52 rounded-full bg-primary/5 blur-2xl" aria-hidden />
            <CardContent className="relative p-5 sm:p-6">
              <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-4">
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-background shadow-sm">
                    {(logoDraft.trim() || settings?.logoUrl) ? (
                      <img src={logoDraft.trim() || settings?.logoUrl || ""} alt="Church logo" className="h-full w-full object-contain p-2" />
                    ) : (
                      <Building2 className="h-7 w-7 text-primary" aria-hidden />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-xl font-semibold tracking-tight">{org?.name ?? "—"}</h2>
                      <Badge variant="secondary" className="text-[10px] capitalize">{org?.plan ?? "—"}</Badge>
                    </div>
                    <p className="mt-0.5 truncate text-sm text-muted-foreground">
                      {org?.denomination || "Church workspace"}
                      {org?.primaryCampusName ? ` · ${org.primaryCampusName}` : ""}
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4 lg:min-w-[540px]">
                  <SnapshotItem icon={Globe2} label="Timezone" value={org?.timezone ?? "—"} />
                  <SnapshotItem icon={Landmark} label="Currency" value={org?.currency ?? "—"} />
                  <SnapshotItem icon={CalendarDays} label="Fiscal year" value={org?.fiscalYearStartMonth ? `Month ${org.fiscalYearStartMonth}` : "—"} />
                  <SnapshotItem icon={ShieldCheck} label="Legal name" value={org?.legalName || "—"} />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/70">
            <CardHeader className="flex flex-col gap-3 border-b bg-muted/20 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Building2 className="h-4.5 w-4.5" aria-hidden />
                </span>
                <div>
                  <CardTitle className="text-base">Church profile</CardTitle>
                  <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                    Identity and branding used across login, public pages, invites and giving cards. Owner-only changes are audited.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant="outline" className="text-[10px]">Owner only</Badge>
                <Button size="sm" variant="outline" disabled={!isOwner || savingProfile} onClick={() => saveProfileMut.mutate()}>
                  <Save /> {savingProfile ? "Saving…" : "Save profile"}
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-6 pt-5">
              <section className="space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">Identity</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-name">Church / organization name</Label>
                    <Input id="church-profile-name" value={orgDraft.name} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, name: e.target.value })} maxLength={120} placeholder="Grace Chapel" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-legal">Legal / registered name</Label>
                    <Input id="church-profile-legal" value={orgDraft.legalName} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, legalName: e.target.value })} maxLength={200} placeholder="Grace Chapel Ministries" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-denomination">Denomination</Label>
                    <Input id="church-profile-denomination" value={orgDraft.denomination} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, denomination: e.target.value })} maxLength={80} placeholder="Non-denominational" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-founded">Founded year</Label>
                    <Input id="church-profile-founded" type="number" min={0} max={9999} value={orgDraft.foundedYear} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, foundedYear: e.target.value })} placeholder="1985" />
                  </div>
                </div>
              </section>

              <section className="space-y-3 border-t pt-5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">Leadership</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-pastor-name">Head pastor</Label>
                    <Input id="church-profile-pastor-name" value={orgDraft.headPastorName} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, headPastorName: e.target.value })} maxLength={120} placeholder="Pastor Ade" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-pastor-phone">Head pastor phone</Label>
                    <Input id="church-profile-pastor-phone" value={orgDraft.headPastorPhone} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, headPastorPhone: e.target.value })} maxLength={40} placeholder="+234…" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-pastor-email">Head pastor email</Label>
                    <Input id="church-profile-pastor-email" type="email" value={orgDraft.headPastorEmail} disabled={!isOwner} onChange={(e) => setOrgDraft({ ...orgDraft, headPastorEmail: e.target.value })} maxLength={160} placeholder="pastor@…" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="church-profile-campus">Primary campus</Label>
                    <Input id="church-profile-campus" value={org?.primaryCampusName ?? ""} disabled />
                    <p className="text-xs text-muted-foreground">Managed on the org/campus record.</p>
                  </div>
                </div>
              </section>

              <section className="space-y-3 border-t pt-5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-primary">Branding</p>
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-muted/40">
                    {(logoDraft.trim() || settings?.logoUrl) ? (
                      <img src={logoDraft.trim() || settings?.logoUrl || ""} alt="Church logo preview" className="h-full w-full object-contain p-2" onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }} />
                    ) : (
                      <Building2 className="h-7 w-7 text-muted-foreground" aria-hidden />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <Label htmlFor="church-profile-logo-file">Upload a logo</Label>
                    <Input
                      id="church-profile-logo-file"
                      type="file"
                      accept="image/*"
                      onChange={(e) => void onLogoFile(e)}
                      disabled={!isOwner || savingProfile}
                      className="text-sm file:mr-3 file:rounded-md file:border-0 file:bg-transparent file:text-sm file:font-medium"
                    />
                    <Input
                      id="church-profile-logo" value={logoDraft} disabled={!isOwner} onChange={(e) => { setLogoDraft(e.target.value); setLogoStorageKey(null); }}
                      placeholder="Or paste an image URL (https://…)" className="sm:max-w-md" maxLength={2048}
                    />
                    <div className="flex flex-wrap gap-2 pt-1">
                      <Button size="sm" variant="outline" disabled={!isOwner || savingProfile} onClick={() => saveProfileMut.mutate()}>
                        <Save /> {savingProfile ? "Saving…" : "Save profile"}
                      </Button>
                      <Button
                        size="sm" variant="ghost"
                        disabled={!isOwner || savingProfile || (!logoDraft.trim() && !logoStorageKey)}
                        onClick={() => {
                          setLogoDraft("");
                          logoDraftRef.current = "";
                          setLogoStorageKey(null);
                          logoStorageKeyRef.current = null;
                          saveProfileMut.mutate();
                        }}
                      >
                        Remove logo
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">PNG/JPG or URL. Used on login, public cards, tenant lookups and celebration cards.</p>
                  </div>
                </div>
              </section>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="text-base">Monthly giving budget</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="budget-input">Budget (₦ per month)</Label>
                  <Input
                    id="budget-input" type="number" min={0} step="1"
                    value={budgetValue}
                    onChange={(e) => setBudgetAmount(e.target.value)}
                    disabled={!isOwner}
                    placeholder="e.g. 40000"
                    className="sm:max-w-xs"
                  />
                  {settings?.monthlyBudgetCents != null ? (
                    <p className="text-xs text-muted-foreground">Current: {fmtMoney(settings.monthlyBudgetCents)} per month.</p>
                  ) : null}
                </div>
                {isOwner ? (
                  <Button disabled={saveMut.isPending || budgetValue === ""} onClick={() => saveMut.mutate()}>
                    <Save /> {saveMut.isPending ? "Saving…" : "Save settings"}
                  </Button>
                ) : (
                  <p className="text-sm text-muted-foreground">Only the Owner can change settings.</p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">Pastor giving visibility</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="pastor-giving-toggle" className="text-sm font-medium">
                      Pastors may view individual giving records
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Off (default): pastors keep aggregate oversight — fund totals, budgets, reports — but cannot open
                      any member&apos;s gift history. On: roles holding the pastor visibility grant can see individual records.
                      Takes effect on next sign-in.
                    </p>
                  </div>
                  <Switch
                    id="pastor-giving-toggle"
                    checked={settings?.pastorCanViewIndividualGiving === true}
                    disabled={!isOwner || pastorToggleMut.isPending}
                    onCheckedChange={(checked) => pastorToggleMut.mutate(checked)}
                    aria-label="Toggle pastor access to individual giving records"
                  />
                </div>
              </CardContent>
            </Card>

            <FeatureFlagsCard settings={settings} isOwner={isOwner} onToggle={(key, enabled) => flagToggleMut.mutate({ key, enabled })} />

            <Card>
              <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Sparkles className="h-4 w-4 text-primary" aria-hidden /> Shepherd AI assistant</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="ai-assistant-toggle" className="text-sm font-medium">
                      Enable Shepherd for this church
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Off (default): the assistant launcher is hidden for everyone. On: members see the
                      &ldquo;Ask Shepherd&rdquo; launcher — each person still only gets what their role grants in
                      Roles &amp; permissions, and every tool call is permission-checked and audited server-side.
                      Surfaces update on next page load.
                    </p>
                  </div>
                  <Switch
                    id="ai-assistant-toggle"
                    checked={settings?.aiAssistantEnabled === true}
                    disabled={!isOwner || aiToggleMut.isPending}
                    onCheckedChange={(checked) => aiToggleMut.mutate(checked)}
                    aria-label="Toggle Shepherd AI assistant for this church"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ai-assistant-name">Assistant display name</Label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      id="ai-assistant-name"
                      value={aiNameValue}
                      onChange={(e) => setAiNameDraft(e.target.value)}
                      disabled={!isOwner || aiNameMut.isPending}
                      placeholder="Shepherd"
                      maxLength={40}
                      className="sm:max-w-xs"
                    />
                    <Button
                      variant="outline"
                      disabled={!isOwner || aiNameMut.isPending || aiNameValue.trim() === (settings?.aiAssistantName ?? "")}
                      onClick={() => aiNameMut.mutate()}
                    >
                      <Save /> {aiNameMut.isPending ? "Saving…" : "Save name"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">Shown in the launcher tooltip and inside the chat panel. Leave blank for the default &ldquo;Shepherd&rdquo;.</p>
                </div>
                <AiHealthStrip />
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">Quiet hours</CardTitle></CardHeader>
              <CardContent>
                <p className="font-mono text-sm text-muted-foreground">{quietHours}</p>
                <p className="mt-2 text-xs text-muted-foreground">Messages and SMS are held during quiet hours; emails queue for the morning.</p>
              </CardContent>
            </Card>
          </div>

          {!isOwner ? (
            <Alert>
              <AlertTitle>Read-only view</AlertTitle>
              <AlertDescription>Settings changes are audited and restricted to the Owner role for two-person accountability.</AlertDescription>
            </Alert>
          ) : null}
        </>
      )}
    </div>
  );
}

// ── integrations (email server + SMS API) ────────────────────────────────────

interface AiHealthDTO {
  orgEnabled: boolean;
  provider: { configured: boolean; source: string; baseUrl?: string; model?: string };
  usage24h: { turns: number; toolCalls: number; deniedToolCalls: number };
  rateLimit: { maxTurnsPer5Min: number };
}

/** LLM provider status + usage, for the Shepherd AI settings card. */
function AiHealthStrip() {
  const q = useApiQuery<AiHealthDTO>(["ai", "health"], "/ai/health");
  if (q.isLoading) return <p className="text-xs text-muted-foreground">Checking AI provider…</p>;
  if (q.error) return null; // non-ai.admin viewers simply see nothing extra
  const h = q.data;
  if (!h) return null;
  return (
    <div className="rounded-lg border bg-muted/40 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">Reasoning service</p>
        {h.provider.configured ? (
          <Badge className="bg-success-bg text-success hover:bg-success-bg">
            Connected · {h.provider.source === "env" ? "environment" : "config file"}
          </Badge>
        ) : (
          <Badge className="bg-destructive text-destructive-foreground hover:bg-destructive">Not configured</Badge>
        )}
      </div>
      {h.provider.configured ? (
        <p className="mt-1 text-muted-foreground">
          {h.provider.baseUrl ?? "SDK default"} · model {h.provider.model ?? "SDK default"}
        </p>
      ) : (
        <p className="mt-1 text-muted-foreground">
          Set <code className="rounded bg-muted px-1">SHEPHERD_AI_BASE_URL</code> and{" "}
          <code className="rounded bg-muted px-1">SHEPHERD_AI_API_KEY</code> in the environment (any OpenAI-compatible
          provider), or create a <code className="rounded bg-muted px-1">.z-ai-config</code> file. Until then Shepherd
          replies with a service-unavailable notice.
        </p>
      )}
      <p className="mt-1.5 text-muted-foreground">
        Last 24h: {h.usage24h.turns} questions · {h.usage24h.toolCalls} tool calls
        {h.usage24h.deniedToolCalls > 0 ? ` · ${h.usage24h.deniedToolCalls} permission-denied (audited)` : ""} ·
        limit {h.rateLimit.maxTurnsPer5Min} questions / 5 min per person
      </p>
    </div>
  );
}


interface IntegrationDTO {
  email: {
    enabled: boolean; provider: string;
    host: string; port: number; secure: boolean;
    username: string; hasPassword: boolean; passwordMask: string | null;
    fromName: string; fromEmail: string;
    configured: boolean; lastVerifiedAt: string | null; lastVerifyError: string | null;
  };
  sms: {
    enabled: boolean; provider: "termii" | "twilio" | "custom";
    hasApiKey: boolean; apiKeyMask: string | null;
    accountSid: string; senderId: string; endpoint: string;
    configured: boolean; lastVerifiedAt: string | null; lastVerifyError: string | null;
  };
  org: { name: string; timezone: string };
}

function IntegrationStatusBadge({ item }: { item: { enabled: boolean; configured: boolean } }) {
  if (item.enabled && item.configured) return <Badge className="bg-success-bg text-success hover:bg-success-bg">Active</Badge>;
  if (item.enabled) return <Badge className="bg-warning-bg text-warning hover:bg-warning-bg">Incomplete</Badge>;
  return <Badge variant="secondary">Off — simulated delivery</Badge>;
}

function VerifyMeta({ item }: { item: { lastVerifiedAt: string | null; lastVerifyError: string | null } }) {
  if (item.lastVerifyError) {
    return <p className="text-xs text-destructive">Last test failed: {item.lastVerifyError}</p>;
  }
  if (item.lastVerifiedAt) {
    return <p className="text-xs text-muted-foreground">Last successful test: {fmtDateTime(item.lastVerifiedAt)}</p>;
  }
  return null;
}

function IntegrationsTab({ isOwner }: { isOwner: boolean }) {
  const q = useApiQuery<IntegrationDTO>(["admin", "integrations"], "/admin/integrations");
  const queryClient = useQueryClient();
  const email = q.data?.email;
  const sms = q.data?.sms;

  // ── email form state (hydrated from server data during first render) ──
  const [emailForm, setEmailForm] = useState({ host: "", port: "587", secure: false, username: "", password: "", fromName: "", fromEmail: "" });
  const [emailTouched, setEmailTouched] = useState(false);
  const [emailHydrated, setEmailHydrated] = useState(false);
  if (email && !emailHydrated && !emailTouched) {
    // React "adjust state during render" pattern — no effect needed.
    setEmailHydrated(true);
    setEmailForm((f) => ({
      ...f,
      host: email.host || "", port: String(email.port || 587), secure: email.secure,
      username: email.username || "", fromName: email.fromName || "", fromEmail: email.fromEmail || "",
    }));
  }
  const [emailEnabledDraft, setEmailEnabledDraft] = useState<boolean | null>(null);
  const emailEnabled = emailEnabledDraft ?? email?.enabled ?? false;

  const emailSaveMut = useMutation({
    mutationFn: () =>
      api.put("/admin/integrations/email", {
        enabled: emailEnabled,
        host: emailForm.host.trim(),
        port: Number(emailForm.port),
        secure: emailForm.secure,
        username: emailForm.username.trim(),
        fromName: emailForm.fromName.trim(),
        fromEmail: emailForm.fromEmail.trim(),
        ...(emailForm.password !== "" ? { password: emailForm.password } : {}),
      }),
    onSuccess: () => {
      toast.success("Email server settings saved.");
      setEmailForm((f) => ({ ...f, password: "" }));
      queryClientRefresh();
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const [testEmailTo, setTestEmailTo] = useState("");
  const emailTestMut = useMutation({
    mutationFn: () => api.post("/admin/integrations/email/test", { to: testEmailTo.trim() || undefined }),
    onSuccess: (res: any) => {
      toast.success(res?.message ?? "Test email sent.");
      queryClientRefresh();
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  // ── SMS form state ──
  const [smsForm, setSmsForm] = useState({ provider: "termii", accountSid: "", apiKey: "", senderId: "", endpoint: "" });
  const [smsTouched, setSmsTouched] = useState(false);
  const [smsHydrated, setSmsHydrated] = useState(false);
  if (sms && !smsHydrated && !smsTouched) {
    setSmsHydrated(true);
    setSmsForm((f) => ({
      ...f,
      provider: sms.provider || "termii", accountSid: sms.accountSid || "",
      senderId: sms.senderId || "", endpoint: sms.endpoint || "",
    }));
  }
  const [smsEnabledDraft, setSmsEnabledDraft] = useState<boolean | null>(null);
  const smsEnabled = smsEnabledDraft ?? sms?.enabled ?? false;

  const smsSaveMut = useMutation({
    mutationFn: () =>
      api.put("/admin/integrations/sms", {
        enabled: smsEnabled,
        provider: smsForm.provider,
        accountSid: smsForm.accountSid.trim(),
        senderId: smsForm.senderId.trim(),
        endpoint: smsForm.endpoint.trim(),
        ...(smsForm.apiKey !== "" ? { apiKey: smsForm.apiKey } : {}),
      }),
    onSuccess: () => {
      toast.success("SMS API settings saved.");
      setSmsForm((f) => ({ ...f, apiKey: "" }));
      queryClientRefresh();
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const [testSmsTo, setTestSmsTo] = useState("");
  const smsTestMut = useMutation({
    mutationFn: () => api.post("/admin/integrations/sms/test", { to: testSmsTo.trim() }),
    onSuccess: (res: any) => {
      toast.success(res?.message ?? "Test SMS sent.");
      queryClientRefresh();
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  function queryClientRefresh() {
    queryClient.invalidateQueries({ queryKey: ["admin", "integrations"] });
  }

  if (q.isLoading) return <LoadingBlock />;
  if (q.error) return <ErrorBlock error={q.error} />;
  if (!email || !sms) return null;

  return (
    <div className="space-y-4">
      <Alert>
        <AlertTitle>Delivery behavior</AlertTitle>
        <AlertDescription>
          When an integration is enabled, Communications sends through your real provider and records per-recipient delivery
          errors. When disabled, sending runs the built-in local simulation so nothing breaks in demos. Secrets are encrypted
          at rest and never shown again after saving.
        </AlertDescription>
      </Alert>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ── Email server (SMTP) ── */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Mail className="h-4 w-4 text-primary" aria-hidden /> Email server (SMTP)
              <IntegrationStatusBadge item={email} />
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="email-int-enabled" className="text-sm font-medium">Enable real email delivery</Label>
                <p className="text-xs text-muted-foreground">Works with Gmail app passwords, Mailgun, Zoho, cPanel SMTP or any standard server.</p>
              </div>
              <Switch
                id="email-int-enabled" checked={emailEnabled} disabled={!isOwner}
                onCheckedChange={(checked) => setEmailEnabledDraft(checked)}
                aria-label="Toggle real email delivery"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="email-int-host">SMTP host</Label>
                <Input id="email-int-host" value={emailForm.host} placeholder="smtp.gmail.com"
                  disabled={!isOwner} onChange={(e) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, host: e.target.value })); }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email-int-port">Port</Label>
                <Input id="email-int-port" type="number" min={1} max={65535} value={emailForm.port}
                  disabled={!isOwner} onChange={(e) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, port: e.target.value })); }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email-int-secure">Encryption</Label>
                <Select value={emailForm.secure ? "ssl" : "starttls"} onValueChange={(v) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, secure: v === "ssl" })); }} disabled={!isOwner}>
                  <SelectTrigger id="email-int-secure"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="starttls">STARTTLS (port 587)</SelectItem>
                    <SelectItem value="ssl">SSL/TLS (port 465)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email-int-username">Username</Label>
                <Input id="email-int-username" value={emailForm.username} placeholder="church@example.com" autoComplete="off"
                  disabled={!isOwner} onChange={(e) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, username: e.target.value })); }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email-int-password">Password</Label>
                <Input id="email-int-password" type="password" value={emailForm.password} placeholder={email.hasPassword ? `Saved: ${email.passwordMask}` : "••••••••"}
                  autoComplete="new-password" disabled={!isOwner}
                  onChange={(e) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, password: e.target.value })); }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email-int-fromname">From name</Label>
                <Input id="email-int-fromname" value={emailForm.fromName} placeholder="Grace Chapel" disabled={!isOwner}
                  onChange={(e) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, fromName: e.target.value })); }} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="email-int-fromemail">From email</Label>
                <Input id="email-int-fromemail" type="email" value={emailForm.fromEmail} placeholder="office@gracechapel.org" disabled={!isOwner}
                  onChange={(e) => { setEmailTouched(true); setEmailForm((f) => ({ ...f, fromEmail: e.target.value })); }} />
              </div>
            </div>
            {isOwner ? (
              <Button disabled={emailSaveMut.isPending} onClick={() => emailSaveMut.mutate()}>
                <Save /> {emailSaveMut.isPending ? "Saving…" : "Save email settings"}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Only the Owner can change integrations.</p>
            )}
            <div className="space-y-2 rounded-md border bg-muted/40 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Test the connection</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input value={testEmailTo} onChange={(e) => setTestEmailTo(e.target.value)}
                  placeholder="Send test to (blank = the SMTP username)" className="sm:max-w-xs" disabled={!isOwner || emailTestMut.isPending} />
                <Button variant="outline" disabled={!isOwner || emailTestMut.isPending || !email.enabled} onClick={() => emailTestMut.mutate()}>
                  <Send /> {emailTestMut.isPending ? "Sending…" : "Send test email"}
                </Button>
              </div>
              <VerifyMeta item={email} />
            </div>
          </CardContent>
        </Card>

        {/* ── SMS API ── */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <MessageSquare className="h-4 w-4 text-primary" aria-hidden /> SMS API
              <IntegrationStatusBadge item={sms} />
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="sms-int-enabled" className="text-sm font-medium">Enable real SMS delivery</Label>
                <p className="text-xs text-muted-foreground">Termii (NG), Twilio, or your own gateway via a custom endpoint.</p>
              </div>
              <Switch
                id="sms-int-enabled" checked={smsEnabled} disabled={!isOwner}
                onCheckedChange={(checked) => setSmsEnabledDraft(checked)}
                aria-label="Toggle real SMS delivery"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sms-int-provider">Provider</Label>
                <Select value={smsForm.provider} onValueChange={(v) => { setSmsTouched(true); setSmsForm((f) => ({ ...f, provider: v })); }} disabled={!isOwner}>
                  <SelectTrigger id="sms-int-provider"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="termii">Termii (Nigeria)</SelectItem>
                    <SelectItem value="twilio">Twilio (global)</SelectItem>
                    <SelectItem value="custom">Custom gateway</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sms-int-sender">Sender ID</Label>
                <Input id="sms-int-sender" value={smsForm.senderId} placeholder="GraceChapel" maxLength={11} disabled={!isOwner}
                  onChange={(e) => { setSmsTouched(true); setSmsForm((f) => ({ ...f, senderId: e.target.value })); }} />
              </div>
              {smsForm.provider === "twilio" ? (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="sms-int-sid">Twilio Account SID</Label>
                  <Input id="sms-int-sid" value={smsForm.accountSid} placeholder="AC…" disabled={!isOwner}
                    onChange={(e) => { setSmsTouched(true); setSmsForm((f) => ({ ...f, accountSid: e.target.value })); }} />
                </div>
              ) : null}
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="sms-int-key">API key</Label>
                <Input id="sms-int-key" type="password" value={smsForm.apiKey} placeholder={sms.hasApiKey ? `Saved: ${sms.apiKeyMask}` : "••••••••"}
                  autoComplete="new-password" disabled={!isOwner}
                  onChange={(e) => { setSmsTouched(true); setSmsForm((f) => ({ ...f, apiKey: e.target.value })); }} />
              </div>
              {smsForm.provider === "custom" ? (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="sms-int-endpoint">Endpoint URL</Label>
                  <Input id="sms-int-endpoint" value={smsForm.endpoint} placeholder="https://sms.yourgateway.com/api/send" disabled={!isOwner}
                    onChange={(e) => { setSmsTouched(true); setSmsForm((f) => ({ ...f, endpoint: e.target.value })); }} />
                  <p className="text-xs text-muted-foreground">POSTs {"{ to, from, message }"} as JSON with an Authorization: Bearer header.</p>
                </div>
              ) : null}
            </div>
            {isOwner ? (
              <Button disabled={smsSaveMut.isPending} onClick={() => smsSaveMut.mutate()}>
                <Save /> {smsSaveMut.isPending ? "Saving…" : "Save SMS settings"}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Only the Owner can change integrations.</p>
            )}
            <div className="space-y-2 rounded-md border bg-muted/40 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Test the connection</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input value={testSmsTo} onChange={(e) => setTestSmsTo(e.target.value)}
                  placeholder="+2348012345678" className="sm:max-w-xs" disabled={!isOwner || smsTestMut.isPending} />
                <Button variant="outline" disabled={!isOwner || smsTestMut.isPending || !sms.enabled} onClick={() => smsTestMut.mutate()}>
                  <Send /> {smsTestMut.isPending ? "Sending…" : "Send test SMS"}
                </Button>
              </div>
              <VerifyMeta item={sms} />
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}


