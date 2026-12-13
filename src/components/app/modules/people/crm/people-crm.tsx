"use client";

/**
 * People CRM v2 — the next-gen People workspace (flag: people.crmV2).
 * Header + tabs (People | Households | Smart Lists | Data Health), clickable
 * permission-scoped insight tiles, debounced server search ("/" to focus),
 * AND/OR filter builder, cursor-paginated virtualized directory, placeholder
 * row drawer. The classic module stays reachable via the header toggle and
 * the per-user `peopleCrm.view` preference.
 *
 * Phase 3: Table | Cards | Board view switcher, multi-select + bulk bar
 * (server re-checks permissions per record), saved smart views (system /
 * personal / shared), "save current view" — all re-entering the SAME scoped
 * list endpoint, so a view or a bulk run can never widen what a viewer sees.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import {
  ArrowUpDown, BookmarkPlus, CalendarClock, ClipboardList, Columns3, Copy, Download, History, Home, Import,
  KanbanSquare, LayoutGrid, Link2, ListFilter, MoreHorizontal, Plus, Search, ShieldCheck, Table2,
  TableProperties, UserPlus, Users, type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  EmptyState, ErrorBlock, LoadingBlock, PageHeader, PersonAvatar, useApiQuery,
  type ModuleProps,
} from "@/components/app/shared";
import { api, qs, ApiError } from "@/lib/api";
import { STAGE_LABELS, canDo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { FilterBuilder, FilterChips, sanitizeFilters, type FilterOptions } from "./crm-filters";
import { INSIGHT_PRESETS, type InsightPreset } from "./crm-insights";
import { CrmTable } from "./crm-table";
import { CrmCards } from "./crm-cards";
import { CrmBoard } from "./crm-board";
import { CrmBulkBar, type BulkAction } from "./crm-bulk-bar";
import { FollowUpsTab } from "./crm-followups";
import { MessageSelectionDialog } from "./crm-message-dialog";
import { PersonProfilePage, type ProfilePerms } from "./crm-profile";
import { SaveViewDialog, SmartListsTab, type ViewDraft } from "./crm-views";
import { PersonFormSheet } from "./person-form-sheet";
import { CustomFieldsAdmin } from "./crm-custom-fields";
import { ImportWizard } from "./crm-import-wizard";
import { ExportDialog } from "./crm-export-dialog";
import { PublicFormsAdmin } from "./crm-public-forms";
import {
  CRM_COLUMNS, DEFAULT_COLUMNS, customColumnId, isCustomColumnId, savePeopleCrmPrefs,
  type CrmInsights, type CrmListResponse, type CrmPersonRow,
  type CrmViewMode, type BulkResult, type CustomFieldDefDTO, type FilterGroup, type PeopleCrmPrefs,
  type SavedViewDTO,
} from "./crm-shared";

/** Board view stops auto-loading beyond this many cards (refine instead). */
const BOARD_CAP = 600;

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * "Join link" — one shareable public URL (WhatsApp group, bulletin, flyer)
 * that lets anyone add themselves to the directory as a guest. No account or
 * password is created; the church follows up from People.
 */
function JoinLinkDialog({ onClose }: { onClose: () => void }) {
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    try {
      const r = await api.post<{ link: string }>("/admin/members/directory-invites", {
        label: label.trim() || undefined,
      });
      setLink(r.link);
      toast.success("Join link ready — copy and share it.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not create the join link.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Share a join link</DialogTitle>
          <DialogDescription>
            Post this link in a WhatsApp group, bulletin, or flyer. People add their own details
            (name, phone, birthday, anniversary, address, parish) straight into People — no portal
            account is created.
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <div className="space-y-3">
            <code className="block break-all rounded-lg border border-border bg-surface-sunken p-3 text-xs text-ink">{link}</code>
            <p className="text-xs text-ink-muted">Anyone with the link can submit. Generate a new one if it spreads too far.</p>
            <Button
              variant="outline"
              onClick={() => { void navigator.clipboard.writeText(link); toast.success("Join link copied."); }}
            >
              <Copy className="h-4 w-4" aria-hidden /> Copy join link
            </Button>
          </div>
        ) : (
          <div className="space-y-1.5">
            <label htmlFor="people-join-label" className="text-sm font-medium text-ink">
              Label <span className="text-ink-muted">(optional — for your reference)</span>
            </label>
            <Input
              id="people-join-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. WhatsApp group — December"
              maxLength={80}
            />
          </div>
        )}
        <DialogFooter>
          {link ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button disabled={busy} onClick={() => void generate()}>
                <Link2 className="h-4 w-4" aria-hidden /> {busy ? "Creating…" : "Generate link"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface PeopleCrmProps extends ModuleProps {  canCreate: boolean;
  /** Phase 3 capability flags — UI hiding only; the server decides for real. */
  canBulk: boolean;
  canViewsManage: boolean;
  canEditPeople: boolean;
  canTags: boolean;
  canGroups: boolean;
  canArchive: boolean;
  /** Phase 6 — mounts the "Fields" custom-definitions tab. */
  canManageCustomFields: boolean;
  /** Phase 7 — import/export/public forms capability flags (UI hiding only). */
  canImport: boolean;
  canExport: boolean;
  canFormsManage: boolean;
  onClassic: () => void;
  /** Phase 6 — duplicate card "Merge": the wrapper owns the MergeDialog. */
  openMergeWith: (duplicateId: string) => void;
}

interface HouseholdCardDTO {
  id: string;
  name: string;
  city?: string | null;
  region?: string | null;
  members: { personId: string; name: string; photoUrl?: string | null; role: string }[];
}

const VIEW_MODES: { id: CrmViewMode; label: string; icon: React.ElementType }[] = [
  { id: "table", label: "Table", icon: Table2 },
  { id: "cards", label: "Cards", icon: LayoutGrid },
  { id: "board", label: "Board", icon: KanbanSquare },
];

export function PeopleCrm({
  user, canCreate, canBulk, canViewsManage, canEditPeople, canTags, canGroups, canArchive,
  canManageCustomFields, canImport, canExport, canFormsManage, onClassic, openMergeWith,
}: PeopleCrmProps) {
  const qc = useQueryClient();
  const canShareJoinLink = (user.permissions ?? []).includes("admin.manage");
  const prefs: PeopleCrmPrefs = useMemo(() => {
    try {
      const raw = JSON.parse(user.preferences ?? "{}") as { peopleCrm?: PeopleCrmPrefs };
      return raw.peopleCrm ?? {};
    } catch {
      return {};
    }
  }, [user.preferences]);

  const [tab, setTab] = useState("people");
  const [viewMode, setViewMode] = useState<CrmViewMode>(prefs.viewMode ?? "cards");
  const [searchText, setSearchText] = useState("");
  const search = useDebounced(searchText, 250);
  const [filters, setFilters] = useState<FilterGroup | null>(null);
  const [sort, setSort] = useState("name");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [density, setDensity] = useState<"default" | "compact">(prefs.density ?? "compact");
  const [columns, setColumns] = useState<string[]>(() => {
    const saved = prefs.columns?.filter((c) => CRM_COLUMNS.some((x) => x.id === c) || isCustomColumnId(c)) ?? [];
    // Legacy "everything on" preferences are migrated in parsePeopleCrmPrefs.
    return saved.length ? saved : [...DEFAULT_COLUMNS];
  });
  const [addOpen, setAddOpen] = useState(false);
  const [formMode, setFormMode] = useState<"add" | "visitor">("add");
  const [importOpen, setImportOpen] = useState(false); // Phase 7
  const [joinOpen, setJoinOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false); // Phase 7
  const [messageIds, setMessageIds] = useState<string[] | null>(null); // bulk bar "Message"
  const [editSheetId, setEditSheetId] = useState<string | null>(null);

  const [hhText, setHhText] = useState("");
  const hhSearch = useDebounced(hhText, 250);
  const searchRef = useRef<HTMLInputElement>(null);

  // ── Phase 4: Profile 360 — full page + peek drawer share the same comps ────
  // Deep-linkable via #/people/:id (the app itself is a single route; the hash
  // survives refresh and the browser back button walks the profile history).
  const [profileId, setProfileId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return /^#\/people\/([\w-]+)/.exec(window.location.hash)?.[1] ?? null;
  });
  const openProfile = useCallback((id: string) => {
    setProfileId(id);
    window.history.pushState({ chmsProfile: id }, "", `#/people/${id}`);
  }, []);
  const closeProfile = useCallback(() => {
    setProfileId(null);
    window.history.pushState({}, "", window.location.pathname + window.location.search);
  }, []);
  useEffect(() => {
    const onPop = () => setProfileId(/^#\/people\/([\w-]+)/.exec(window.location.hash)?.[1] ?? null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // Deep-link API for the ⌘K palette (and future surfaces): open a person's
  // Profile 360 from anywhere. Idempotent when the profile is already open.
  useEffect(() => {
    const onOpenPerson = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id) openProfile(id);
    };
    window.addEventListener("chms:person:open", onOpenPerson);
    return () => window.removeEventListener("chms:person:open", onOpenPerson);
  }, [openProfile]);
  const profilePerms: ProfilePerms = useMemo(
    () => ({ canEditPeople, canTags, canGroups, onEditPerson: (id: string) => setEditSheetId(id) }),
    [canEditPeople, canTags, canGroups]
  );

  // ── Phase 3: selection + bulk state ────────────────────────────────────────
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [bulkSnapshot, setBulkSnapshot] = useState<{ search: string; filters: FilterGroup | null } | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);

  const sanitized = useMemo(() => sanitizeFilters(filters), [filters]);
  const listKey = useMemo(
    () => ["people", "v2", "list", { search, filters: sanitized, sort, dir }] as const,
    [search, sanitized, sort, dir]
  );

  // ── queries ────────────────────────────────────────────────────────────────
  const insightsQ = useApiQuery<CrmInsights>(["people", "v2", "insights"], "/people/v2/insights");
  const optionsQ = useApiQuery<FilterOptions>(["people", "v2", "options"], "/people/v2/options", {
    staleTime: 300_000,
  } as Partial<UseQueryOptions<FilterOptions, ApiError>>);
  // Phase 6 — custom field definitions (forms, columns, filters). Values are
  // role-filtered per row by the server; definitions themselves are not secret.
  const cfDefsQ = useApiQuery<{ items: CustomFieldDefDTO[] }>(["people", "customfields"], "/people/custom-fields", {
    staleTime: 60_000,
  } as Partial<UseQueryOptions<{ items: CustomFieldDefDTO[] }, ApiError>>);
  const cfDefs = useMemo(() => cfDefsQ.data?.items ?? [], [cfDefsQ.data]);

  const listQ = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) =>
      api.post<CrmListResponse>("/people/v2/list", {
        search: search || undefined,
        filters: sanitized ?? undefined,
        sort,
        dir,
        cursor: pageParam,
        pageSize: 100,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const hhQ = useApiQuery<{ items: HouseholdCardDTO[] }>(
    ["households", hhSearch],
    `/households${qs({ search: hhSearch || undefined })}`,
    { enabled: tab === "households" },
  );

  const rows = useMemo(() => listQ.data?.pages.flatMap((p) => p.items) ?? [], [listQ.data]);
  const total = listQ.data?.pages[0]?.total ?? 0;
  const stageCounts = listQ.data?.pages[0]?.stageCounts;

  // Selection follows the matching set: any change to search/filters resets it.
  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setAllMatching(false);
    setBulkSnapshot(null);
  }, []);
  useEffect(() => {
    clearSelection();
  }, [search, sanitized, clearSelection]);

  const selectedCount = allMatching ? total : selectedIds.size;

  const toggleRow = useCallback((id: string) => {
    setAllMatching(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setAllMatching(false);
    setSelectedIds((prev) => {
      const allSelected = rows.length > 0 && rows.every((r) => prev.has(r.id));
      return allSelected ? new Set() : new Set(rows.map((r) => r.id));
    });
  }, [rows]);

  const selectAllMatching = useCallback(() => {
    setAllMatching(true);
    setSelectedIds(new Set());
    setBulkSnapshot({ search, filters: sanitized });
  }, [search, sanitized]);

  /** ONE bulk entry point — the server re-checks permissions per record. */
  const runBulk = useCallback(async (action: BulkAction, params: Record<string, unknown>): Promise<BulkResult> => {
    const body = allMatching && bulkSnapshot
      ? { action, allMatching: true, search: bulkSnapshot.search || undefined, filters: bulkSnapshot.filters ?? undefined, params }
      : { action, personIds: [...selectedIds], params };
    const res = await api.post<BulkResult>("/people/bulk", body);
    void qc.invalidateQueries({ queryKey: ["people"] });
    return res;
  }, [allMatching, bulkSnapshot, selectedIds, qc]);

  /** CSV download of the selection (or all matching) via the v2 export. */
  const exportSelection = useCallback(async () => {
    const body = allMatching && bulkSnapshot
      ? { search: bulkSnapshot.search || undefined, filters: bulkSnapshot.filters ?? undefined }
      : { personIds: [...selectedIds] };
    try {
      const res = await fetch("/api/v1/people/v2/export.csv", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        let msg = "Export failed.";
        try {
          const j = await res.json();
          msg = j?.message ?? msg;
        } catch { /* not json */ }
        toast.error(msg);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "people-export.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Export ready — check your downloads");
    } catch {
      toast.error("Export failed.");
    }
  }, [allMatching, bulkSnapshot, selectedIds]);

  /** Board drag: optimistic stage move through the EXISTING stage endpoint,
   *  rolled back by refetching the truth when the server rejects it. */
  const movePerson = useCallback((personId: string, fromStage: string, toStage: string) => {
    if (fromStage === toStage) return;
    setMovingId(personId);
    qc.setQueryData<unknown>(listKey, (old: CrmListResponse & { pages: CrmListResponse[]; pageParams: unknown[] } | undefined) => {
      if (!old?.pages) return old;
      return {
        ...old,
        pages: old.pages.map((p) => ({
          ...p,
          items: p.items.map((it) => (it.id === personId ? { ...it, lifecycleStage: toStage } : it)),
          stageCounts: p.stageCounts
            ? {
                ...p.stageCounts,
                [fromStage]: Math.max(0, (p.stageCounts[fromStage] ?? 0) - 1),
                [toStage]: (p.stageCounts[toStage] ?? 0) + 1,
              }
            : p.stageCounts,
        })),
      };
    });
    void (async () => {
      try {
        await api.post(`/people/${personId}/stage`, { stage: toStage });
        toast.success(`Moved to ${STAGE_LABELS[toStage] ?? toStage}`);
        void qc.invalidateQueries({ queryKey: ["people", "v2", "insights"] });
      } catch (err) {
        void qc.invalidateQueries({ queryKey: listKey }); // rollback to server truth
        toast.error(err instanceof ApiError ? err.message : "Could not move that person.");
      } finally {
        setMovingId(null);
      }
    })();
  }, [qc, listKey]);

  // Board mode: auto-load pages up to the cap so columns feel complete.
  useEffect(() => {
    if (tab !== "people" || viewMode !== "board") return;
    if (rows.length >= BOARD_CAP || !listQ.hasNextPage || listQ.isFetchingNextPage) return;
    void listQ.fetchNextPage();
  }, [tab, viewMode, rows.length, listQ.hasNextPage, listQ.isFetchingNextPage, listQ.fetchNextPage]);

  // ── "/" focuses search (unless typing somewhere else or a dialog is open) ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement;
      const tag = el?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || (el as HTMLElement | null)?.isContentEditable) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setTab("people");
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onSortChange = useCallback((id: string) => {
    setSort((prevSort) => {
      if (prevSort === id) {
        setDir((d) => (d === "asc" ? "desc" : "asc"));
        return prevSort;
      }
      setDir("asc");
      return id;
    });
  }, []);

  const onPreset = useCallback((preset: InsightPreset) => {
    setFilters(preset.filter(new Date()));
    setTab("people");
  }, []);

  const switchViewMode = useCallback((m: CrmViewMode) => {
    setViewMode(m);
    void savePeopleCrmPrefs({ viewMode: m, viewModeVersion: 2 });
  }, []);

  const updateDensity = (d: "default" | "compact") => {
    setDensity(d);
    void savePeopleCrmPrefs({ density: d });
  };

  // Phase 6 — column registry: core columns + custom "show in table" fields.
  const availableColumns = useMemo(
    () => [
      ...CRM_COLUMNS.map((c) => ({ id: c.id as string, label: c.label, sortable: c.sortable, core: true })),
      ...cfDefs
        .filter((f) => f.showInList && !f.archivedAt)
        .map((f) => ({ id: customColumnId(f.key), label: f.label, sortable: false, core: false })),
    ],
    [cfDefs]
  );
  const columnLabels = useMemo(
    () => Object.fromEntries(availableColumns.filter((c) => !c.core).map((c) => [c.id, c.label])),
    [availableColumns]
  );

  const toggleColumn = (id: string) => {
    setColumns((prev) => {
      let next: string[];
      if (prev.includes(id)) {
        if (prev.length === 1 || id === "name") return prev; // "name" always stays
        next = prev.filter((c) => c !== id);
      } else {
        next = availableColumns.filter((c) => prev.includes(c.id) || c.id === id).map((c) => c.id);
      }
      void savePeopleCrmPrefs({ columns: next, columnsVersion: 2 });
      return next;
    });
  };

  /** Open a saved view: resets the matching set to EXACTLY the view's filters. */
  const applyView = useCallback((v: SavedViewDTO) => {
    setSearchText("");
    setFilters(
      v.filters && v.filters.conditions.length > 0
        ? { match: v.filters.match === "any" ? "any" : "all", conditions: v.filters.conditions.map((c) => ({ ...c })) }
        : null
    );
    if (v.sort) {
      setSort(v.sort.sort);
      setDir(v.sort.dir);
    }
    if (v.columns && v.columns.length > 0) {
      const valid = v.columns.filter((c) => availableColumns.some((x) => x.id === c));
      if (valid.length > 0) setColumns(valid.includes("name") ? valid : ["name", ...valid]);
    }
    const mode = v.viewType ?? "table";
    setViewMode(mode);
    void savePeopleCrmPrefs({ viewMode: mode, viewModeVersion: 2 });
    clearSelection();
    setTab("people");
  }, [clearSelection, availableColumns]);

  const scopeLabel = insightsQ.data?.scope === "relationships"
    ? "your household, dependents & groups you lead"
    : "your whole church";

  // Follow-ups tab visibility: staff with people editing rights (suggestions)
  // or anyone the pipeline module already exposes tasks to.
  const canFollowUps = canEditPeople || canDo(user, "pipeline.view") || canDo(user, "pipeline.tasks.own");
  // Messaging mirror (server decides for real): comms.send or any channel key.
  const canMessage = (user.permissions ?? []).some(
    (p) => p === "comms.send" || p === "comms.email.send" || p === "comms.sms.send" || p === "comms.whatsapp.send",
  );

  const filterOptions: FilterOptions = useMemo(
    () => ({ ...(optionsQ.data ?? { campuses: [], groups: [], tags: [] }), customFields: cfDefs }),
    [optionsQ.data, cfDefs]
  );

  const saveDraft: ViewDraft = useMemo(
    () => ({ filters: sanitized, columns, sort: { sort, dir }, viewType: viewMode }),
    [sanitized, columns, sort, dir, viewMode]
  );

  // Left rail — the module's section navigation (replaces the old tab strip).
  interface RailItem { key: string; label: string; icon: LucideIcon; badge?: number }
  const railGroups: { label: string; items: RailItem[] }[] = [
    {
      label: "Congregation",
      items: [
        { key: "people", label: "Directory", icon: Users, badge: insightsQ.data?.stats.totalActive ?? total },
        { key: "households", label: "Households", icon: Home },
        ...(canFollowUps ? [{ key: "followups", label: "Follow-ups", icon: ClipboardList }] : []),
      ],
    },
    {
      label: "Workflow",
      items: [
        { key: "smartlists", label: "Smart lists", icon: ListFilter },
        { key: "datahealth", label: "Data health", icon: ShieldCheck },
      ],
    },
    ...(canManageCustomFields || canFormsManage
      ? [{
          label: "Configure",
          items: [
            ...(canManageCustomFields ? [{ key: "fields", label: "Custom fields", icon: TableProperties }] : []),
            ...(canFormsManage ? [{ key: "forms", label: "Public forms", icon: ClipboardList }] : []),
          ],
        }]
      : []),
  ];
  const railFlat = railGroups.flatMap((g) => g.items);

  return (
    <TooltipProvider delayDuration={200}>
      {/* ── Phase 4: full Profile 360 page replaces the workspace ── */}
      {profileId ? (
        <PersonProfilePage
          personId={profileId}
          onBack={closeProfile}
          perms={profilePerms}
          onOpenPerson={openProfile}
        />
      ) : (
      <div className="flex min-h-0 flex-col gap-5">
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
                  <Users className="h-3 w-3" aria-hidden /> Congregation
                </span>
                <h1 className="mt-3 font-display text-[1.9rem] font-semibold leading-none tracking-[-0.02em] text-ink">
                  People
                </h1>
                <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-secondary">
                  Every guest, attender and member — searchable, cared for, and connected.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {canShareJoinLink ? (
                  <Button type="button" variant="outline" size="sm" className="h-10 gap-2" onClick={() => setJoinOpen(true)} aria-label="Create a shareable join link">
                    <Link2 className="h-4 w-4" aria-hidden /> Join link
                  </Button>
                ) : null}
                {canImport ? (
                  <Button type="button" variant="outline" size="sm" className="h-10 gap-2" onClick={() => setImportOpen(true)} aria-label="Import people from a spreadsheet">
                    <Import className="h-4 w-4" aria-hidden /> Import
                  </Button>
                ) : null}
                {canCreate ? (
                  <Button type="button" size="sm" className="h-10 gap-2" onClick={() => { setFormMode("add"); setAddOpen(true); }}>
                    <Plus className="h-4 w-4" aria-hidden /> Add person
                  </Button>
                ) : null}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" size="icon" className="h-10 w-10" aria-label="More people actions">
                      <MoreHorizontal className="h-4 w-4" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={onClassic}>
                      <History className="h-4 w-4" aria-hidden /> Classic view
                    </DropdownMenuItem>
                    {canCreate ? (
                      <DropdownMenuItem onSelect={() => { setFormMode("visitor"); setAddOpen(true); }}>
                        <UserPlus className="h-4 w-4" aria-hidden /> Quick-add visitor
                      </DropdownMenuItem>
                    ) : null}
                    {canExport ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => setExportOpen(true)}>
                          <Download className="h-4 w-4" aria-hidden /> Export people
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {insightsQ.data ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
                {INSIGHT_PRESETS.map((preset) => {
                  const Icon = preset.icon;
                  const tone =
                    preset.tone === "positive" ? "text-success"
                    : preset.tone === "warning" ? "text-warning"
                    : preset.tone === "negative" ? "text-danger"
                    : "text-primary";
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() => onPreset(preset)}
                      className="group rounded-xl border border-border bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">
                        <Icon className={cn("h-3 w-3", tone)} aria-hidden />
                        <span className="truncate">{preset.label}</span>
                      </span>
                      <span className="mt-0.5 flex items-baseline gap-2">
                        <span className={cn("font-display text-xl font-semibold tabular-nums", tone)}>
                          {insightsQ.data.stats[preset.key]}
                        </span>
                        <span className="text-[10px] text-ink-muted opacity-0 transition-opacity group-hover:opacity-100">
                          view in list
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </header>

        <div className="flex min-h-0 items-start gap-5">
          <aside className="sticky top-20 hidden w-56 shrink-0 xl:block">
            <nav aria-label="People sections" className="rounded-2xl border border-border bg-surface p-1.5 shadow-xs">
              {railGroups.map((group) => (
                <div key={group.label} className="py-1 first:pt-0 last:pb-0">
                  <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
                    {group.label}
                  </p>
                  <ul className="space-y-0.5">
                    {group.items.map((item) => {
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
                            {item.badge != null && item.badge > 0 ? (
                              <span className={cn(
                                "rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums",
                                active ? "bg-white/20 text-white" : "bg-surface-sunken text-ink-muted",
                              )}>
                                {item.badge}
                              </span>
                            ) : null}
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
            <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1 xl:hidden" role="group" aria-label="People sections">
              {railFlat.map((item) => {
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
              <TabsList aria-label="People sections" className="sr-only">
            <TabsTrigger value="people">People</TabsTrigger>
            <TabsTrigger value="households">Households</TabsTrigger>
            {canFollowUps ? <TabsTrigger value="followups">Follow-ups</TabsTrigger> : null}
            <TabsTrigger value="smartlists">Smart Lists</TabsTrigger>
            <TabsTrigger value="datahealth">Data Health</TabsTrigger>
            {canManageCustomFields ? <TabsTrigger value="fields">Fields</TabsTrigger> : null}
            {canFormsManage ? <TabsTrigger value="forms">Forms</TabsTrigger> : null}
          </TabsList>

          {/* ── People tab ── */}
          <TabsContent value="people" className="mt-4 flex min-h-0 flex-col gap-4 outline-none">
            {/* Toolbar — search, filters, view switcher, column controls */}
            <div className="sticky top-20 z-30 flex flex-col gap-3 rounded-2xl border border-border bg-surface/95 p-2.5 shadow-xs backdrop-blur">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-44 flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
                  <Input
                    ref={searchRef}
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Search name, email or phone…"
                    aria-label="Search people"
                    className="h-10 rounded-full border-transparent bg-surface-sunken pl-10 shadow-none focus-visible:bg-surface"
                  />
                </div>
                <FilterBuilder filters={filters} options={filterOptions} onChange={setFilters} />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="outline" className="h-10 gap-2 rounded-full" aria-label="Sort people">
                      <ArrowUpDown className="h-4 w-4" aria-hidden />
                      <span className="hidden sm:inline">Sort</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuLabel className="text-xs">Sort by</DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      value={`${sort}:${dir}`}
                      onValueChange={(v) => {
                        const [nextSort, nextDir] = v.split(":");
                        setSort(nextSort);
                        setDir(nextDir as "asc" | "desc");
                      }}
                    >
                      <DropdownMenuRadioItem value="name:asc">Name A–Z</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="name:desc">Name Z–A</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="lastSeen:desc">Recently seen</DropdownMenuRadioItem>
                      <DropdownMenuRadioItem value="createdAt:desc">Newest first</DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <div className="flex items-center gap-1 rounded-full border border-border bg-surface p-0.5" role="group" aria-label="View mode">
                  {VIEW_MODES.map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={cn(
                        "flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        viewMode === id ? "bg-ink text-white shadow-xs" : "text-ink-muted hover:text-ink",
                      )}
                      aria-pressed={viewMode === id}
                      onClick={() => switchViewMode(id)}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden />
                      <span className="hidden md:inline">{label}</span>
                    </button>
                  ))}
                </div>
                {viewMode === "table" ? (
                  <>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="outline" className="h-10 gap-2 rounded-full" aria-label="Row density">
                          <TableProperties className="h-4 w-4" aria-hidden />
                          <span className="hidden 2xl:inline">{density === "compact" ? "Compact" : "Comfy"}</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel className="text-xs">Row density</DropdownMenuLabel>
                        <DropdownMenuRadioGroup value={density} onValueChange={(v) => updateDensity(v as "default" | "compact")}>
                          <DropdownMenuRadioItem value="default">Comfy</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="compact">Compact</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="outline" className="h-10 gap-2 rounded-full" aria-label="Choose columns">
                          <Columns3 className="h-4 w-4" aria-hidden />
                          <span className="hidden 2xl:inline">Columns</span>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto scroll-slim">
                        <DropdownMenuLabel className="text-xs">Visible columns</DropdownMenuLabel>
                        {availableColumns.map((c) => (
                          <DropdownMenuCheckboxItem
                            key={c.id}
                            checked={columns.includes(c.id)}
                            onCheckedChange={() => toggleColumn(c.id)}
                            disabled={c.core && c.id === "name"}
                            onSelect={(e) => e.preventDefault()}
                            aria-label={`${columns.includes(c.id) ? "Hide" : "Show"} ${c.label} column`}
                          >
                            {c.label}
                          </DropdownMenuCheckboxItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="h-10 gap-2 rounded-full"
                  onClick={() => setSaveOpen(true)}
                  aria-label="Save current view as a smart list"
                >
                  <BookmarkPlus className="h-4 w-4" aria-hidden />
                  <span className="hidden sm:inline">Save view</span>
                </Button>
              </div>
              {sanitized ? (
                <FilterChips filters={sanitized} options={filterOptions} onChange={setFilters} />
              ) : null}
            </div>

            <div className="flex items-baseline justify-between gap-3 px-1">
              <p className="text-xs text-ink-muted">
                <span className="font-display text-sm font-semibold tabular-nums text-ink">{total}</span>{" "}
                {total === 1 ? "person" : "people"}
                {search ? ` · matching “${search}”` : ""}
                {sanitized ? " · filtered" : ""}
                {listQ.isFetching ? <span className="ml-2">updating…</span> : null}
              </p>
              <p className="hidden text-xs text-ink-muted sm:block">Counts cover {scopeLabel}</p>
            </div>

            <div className="min-h-[420px] flex-1">
              {viewMode === "cards" ? (
                <CrmCards
                  rows={rows}
                  totalCount={total}
                  isLoading={listQ.isLoading}
                  isFetchingNextPage={listQ.isFetchingNextPage}
                  hasNextPage={listQ.hasNextPage}
                  error={listQ.error}
                  hasNarrowing={Boolean(search || sanitized)}
                  selection={canBulk ? selectedIds : null}
                  onToggleRow={toggleRow}
                  onRowOpen={(row) => openProfile(row.id)}
                  onLoadMore={() => void listQ.fetchNextPage()}
                  onClearNarrowing={() => {
                    setSearchText("");
                    setFilters(null);
                  }}
                  emptyAction={
                    canCreate ? (
                      <Button type="button" onClick={() => { setFormMode("add"); setAddOpen(true); }}>
                        <Plus className="h-4 w-4" /> Add person
                      </Button>
                    ) : undefined
                  }
                />
              ) : viewMode === "board" ? (
                <CrmBoard
                  rows={rows}
                  stageCounts={stageCounts}
                  canDrag={canEditPeople}
                  isLoading={listQ.isLoading}
                  totalCount={total}
                  onMovePerson={movePerson}
                  isMoving={movingId !== null}
                  onRowOpen={(row) => openProfile(row.id)}
                />
              ) : (
                <CrmTable
                  rows={rows}
                  density={density}
                  columns={columns}
                  columnLabels={columnLabels}
                  customDefs={cfDefs}
                  sort={sort}
                  dir={dir}
                  totalCount={total}
                  isLoading={listQ.isLoading}
                  isFetchingNextPage={listQ.isFetchingNextPage}
                  hasNextPage={listQ.hasNextPage}
                  error={listQ.error}
                  hasNarrowing={Boolean(search || sanitized)}
                  selection={canBulk ? selectedIds : null}
                  onToggleRow={toggleRow}
                  onToggleAll={toggleAll}
                  onSortChange={onSortChange}
                  onRowOpen={(row) => openProfile(row.id)}
                  onLoadMore={() => void listQ.fetchNextPage()}
                  onClearNarrowing={() => {
                    setSearchText("");
                    setFilters(null);
                  }}
                  emptyAction={
                    canCreate ? (
                      <Button type="button" onClick={() => { setFormMode("add"); setAddOpen(true); }}>
                        <Plus className="h-4 w-4" /> Add person
                      </Button>
                    ) : undefined
                  }
                />
              )}
            </div>

            {canBulk && selectedCount > 0 && !listQ.isLoading ? (
              <CrmBulkBar
                selectedCount={selectedCount}
                totalMatching={total}
                allMatching={allMatching}
                options={filterOptions}
                canTags={canTags}
                canGroups={canGroups}
                canArchive={canArchive}
                selectedIds={[...selectedIds]}
                canMessage={canMessage}
                onSelectAllMatching={selectAllMatching}
                onRun={runBulk}
                onExport={() => void exportSelection()}
                onMessage={(ids) => setMessageIds(ids)}
                onDone={clearSelection}
              />
            ) : null}
          </TabsContent>

          {/* ── Follow-ups tab — rule-based suggestions + my open tasks ── */}
          {canFollowUps ? (
            <TabsContent value="followups" className="mt-4 outline-none">
              <FollowUpsTab user={user} onOpenPerson={openProfile} canEditPeople={canEditPeople} />
            </TabsContent>
          ) : null}

          {/* ── Households tab ── */}
          <TabsContent value="households" className="mt-4 space-y-4 outline-none">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-52 flex-1">
                <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input
                  value={hhText}
                  onChange={(e) => setHhText(e.target.value)}
                  placeholder="Search households…"
                  className="pl-8"
                  aria-label="Search households"
                />
              </div>
              <span className="text-sm tabular-nums text-muted-foreground">
                {hhQ.data ? `${hhQ.data.items.length} ${hhQ.data.items.length === 1 ? "household" : "households"}` : "…"}
              </span>
            </div>
            {hhQ.isLoading ? (
              <LoadingBlock label="Loading households…" />
            ) : hhQ.error ? (
              <ErrorBlock error={hhQ.error} />
            ) : (hhQ.data?.items.length ?? 0) === 0 ? (
              <EmptyState
                icon={Home}
                title="No households found"
                description={hhSearch ? `Nothing matches “${hhSearch}”.` : "Households appear as people are added to families."}
              />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {hhQ.data?.items.map((h) => (
                  <div key={h.id} className="rounded-lg border bg-card p-4 shadow-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                          <Home className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="truncate">{h.name}</span>
                        </h3>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {[h.city, h.region].filter(Boolean).join(", ") || "No address on file"}
                        </p>
                      </div>
                      <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                        {h.members.length} member{h.members.length === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <div className="flex -space-x-1.5" aria-hidden>
                        {h.members.slice(0, 6).map((m) => (
                          <PersonAvatar key={m.personId} name={m.name} src={m.photoUrl} className="h-7 w-7 text-[9px]" />
                        ))}
                      </div>
                      <span className="sr-only">{h.members.map((m) => m.name).join(", ")}</span>
                      {h.members.slice(0, 3).map((m) => (
                        <button
                          key={m.personId}
                          type="button"
                          className="rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          onClick={() => openProfile(m.personId)}
                        >
                          {m.name.split(" ")[0]}
                        </button>
                      ))}
                      {h.members.length > 3 ? <span className="text-xs text-muted-foreground">+{h.members.length - 3} more</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          {/* ── Smart Lists tab (Phase 3: saved views) ── */}
          <TabsContent value="smartlists" className="mt-4 outline-none">
            <SmartListsTab
              options={filterOptions}
              canViewsManage={canViewsManage}
              onApply={applyView}
              onSaveCurrent={() => setSaveOpen(true)}
            />
          </TabsContent>

          {/* ── Data Health tab (Phase 3 placeholder) ── */}
          <TabsContent value="datahealth" className="mt-4 space-y-3 outline-none">
            <div className="rounded-xl border bg-card">
              <EmptyState
                icon={ShieldCheck}
                title="Data health checks are being wired up"
                description="The engine already flags missing contact details, stale attendance and guardian gaps server-side — the guided repair flow lands with the data toolkit."
              />
            </div>
            <ul className="grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
              <li className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2"><CalendarClock className="h-4 w-4 text-warning" aria-hidden /> People not seen in 4+ weeks</li>
              <li className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2"><ClipboardList className="h-4 w-4" aria-hidden /> Missing phone / email records</li>
              <li className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2"><ShieldCheck className="h-4 w-4 text-danger" aria-hidden /> Minors without a guardian</li>
              <li className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2"><ListFilter className="h-4 w-4" aria-hidden /> Possible duplicates to merge</li>
            </ul>
          </TabsContent>

          {/* ── Custom fields tab (Phase 6) — people.customfields.manage only ── */}
          {canManageCustomFields ? (
            <TabsContent value="fields" className="mt-4 outline-none">
              <CustomFieldsAdmin />
            </TabsContent>
          ) : null}

          {/* ── Public forms tab (Phase 7) — people.forms.manage only ── */}
          {canFormsManage ? (
            <TabsContent value="forms" className="mt-4 outline-none">
              <PublicFormsAdmin />
            </TabsContent>
          ) : null}
        </Tabs>
          </div>
        </div>

        <SaveViewDialog
          open={saveOpen}
          onClose={() => setSaveOpen(false)}
          onSaved={() => { /* lists refresh via query invalidation */ }}
          draft={saveDraft}
          editing={null}
          canViewsManage={canViewsManage}
        />
      </div>
      )}

      {/* Phase 7 — import wizard + scoped export dialog */}
      <ImportWizard open={importOpen} onClose={() => setImportOpen(false)} />
      {joinOpen ? <JoinLinkDialog onClose={() => setJoinOpen(false)} /> : null}

      {/* Bulk bar "Message" — consent-checked composer over the explicit selection */}
      {messageIds?.length ? (
        <MessageSelectionDialog
          personIds={messageIds}
          permissions={user.permissions ?? []}
          onClose={() => setMessageIds(null)}
        />
      ) : null}
      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        search={search}
        filters={filters}
        sort={sort}
        dir={dir}
        tableColumns={columns}
        customFields={cfDefs}
      />

      {/* Phase 6 — the ONE add/visitor form (replaces the old add dialog);
          rendered OUTSIDE the profile-page branch so Edit works there too. */}
      <PersonFormSheet
        key={`form-${formMode}`}
        open={addOpen}
        mode={formMode}
        customFields={cfDefs}
        viewerRoleKeys={user.roleKeys ?? []}
        onClose={() => setAddOpen(false)}
        onSaved={() => {
          void listQ.refetch();
          void insightsQ.refetch();
          void qc.invalidateQueries({ queryKey: ["people"] });
        }}
        onOpenPerson={(id) => { setAddOpen(false); openProfile(id); }}
        onMergeRequested={(dupId) => { setAddOpen(false); openMergeWith(dupId); }}
      />

      {/* Phase 6 — profile "Edit" opens the same sheet in edit mode */}
      {editSheetId ? (
        <PersonFormSheet
          key={`edit-${editSheetId}`}
          open
          mode="edit"
          editPersonId={editSheetId}
          customFields={cfDefs}
          viewerRoleKeys={user.roleKeys ?? []}
          onClose={() => setEditSheetId(null)}
          onSaved={() => {
            void qc.invalidateQueries({ queryKey: ["people"] });
          }}
          onOpenPerson={(id) => { setEditSheetId(null); openProfile(id); }}
        />
      ) : null}
    </TooltipProvider>
  );
}
