"use client";

/**
 * CommandPalette — ⌘K / Ctrl+K global launcher (cmdk-based).
 * Role-aware: module entries come from modulesFor(user), i.e. the exact same
 * permission checks that shape the sidebar — nothing is bypassed. Also offers
 * theme switching (via the chms:theme:set event handled by ThemeProvider),
 * the AI assistant (permission-gated) and sign out.
 *
 * Universal record search: from 2 characters the palette queries
 * GET /search (server re-checks per-entity permissions) and lists people,
 * groups, events, meetings, documents and gifts under "Records". Selecting a
 * record navigates to its module; person records deep-link straight into
 * Profile 360 via #/people/:id + the chms:person:open event. Recent records
 * are remembered locally and shown when the query is empty.
 *
 * Mount once inside AppShell; open via the "chms:palette:open" window event
 * or ⌘K / Ctrl+K.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem,
  CommandList, CommandSeparator,
} from "@/components/ui/command";
import { modulesFor, GROUP_LABELS, type ModuleDef } from "@/components/app/module-registry";
import { THEMES } from "@/components/app/theme/theme";
import { canDo, moduleLevel, type SessionUser } from "@/lib/types";
import { api, qs } from "@/lib/api";
import {
  CalendarDays, FolderOpen, HandCoins, Loader2, LogOut, Monitor, Palette, Search,
  Sparkles, UserRound, UsersRound, Video,
} from "lucide-react";

const GROUP_ORDER: ModuleDef["group"][] = ["overview", "ministry", "finance", "system"];

// ── record search ────────────────────────────────────────────────────────────

type SearchEntityType = "person" | "group" | "event" | "meeting" | "document" | "gift";

interface SearchHit {
  type: SearchEntityType;
  id: string;
  title: string;
  subtitle: string | null;
  module: string;
  personId?: string;
}

const TYPE_ICON: Record<SearchEntityType, React.ComponentType<{ className?: string }>> = {
  person: UserRound,
  group: UsersRound,
  event: CalendarDays,
  meeting: Video,
  document: FolderOpen,
  gift: HandCoins,
};

const TYPE_LABEL: Record<SearchEntityType, string> = {
  person: "Person",
  group: "Group",
  event: "Event",
  meeting: "Meeting",
  document: "Document",
  gift: "Gift",
};

const RECENTS_KEY = "chms:palette:recent";

function loadRecents(): SearchHit[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "[]") as SearchHit[];
    return Array.isArray(raw) ? raw.slice(0, 5) : [];
  } catch {
    return [];
  }
}

function rememberHit(hit: SearchHit) {
  try {
    const next = [hit, ...loadRecents().filter((h) => !(h.id === hit.id && h.type === hit.type))].slice(0, 5);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    /* private mode - ignore */
  }
}

export function useCommandPalette(
  user: SessionUser,
  onNavigate: (key: string) => void,
  onLogout: () => void
) {
  const openPalette = useCallback(() => {
    window.dispatchEvent(new CustomEvent("chms:palette:open"));
  }, []);

  const palette = <CommandPalette user={user} onNavigate={onNavigate} onLogout={onLogout} />;

  return { openPalette, palette };
}

function CommandPalette({
  user,
  onNavigate,
  onLogout,
}: {
  user: SessionUser;
  onNavigate: (key: string) => void;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [recents, setRecents] = useState<SearchHit[]>([]);
  const debounceRef = useRef<number | null>(null);

  const resetSearch = useCallback(() => {
    setQuery("");
    setHits(null);
    setSearching(false);
    setRecents(loadRecents());
  }, []);

  useEffect(() => {
    const onOpen = () => {
      setOpen((v) => {
        if (!v) resetSearch(); // fresh state each open
        return !v;
      });
    };
    window.addEventListener("chms:palette:open", onOpen);
    return () => window.removeEventListener("chms:palette:open", onOpen);
  }, [resetSearch]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((v) => {
          if (!v) resetSearch();
          return !v;
        });
      }
    };
    document.addEventListener("keydown", down);
    return () => document.removeEventListener("keydown", down);
  }, [resetSearch]);

  // Debounced universal search — only from 2 characters.
  useEffect(() => {
    const trimmed = query.trim();
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    if (trimmed.length < 2) {
      setHits(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    debounceRef.current = window.setTimeout(async () => {
      try {
        const resp = await api.get<{ query: string; hits: SearchHit[] }>(`/search${qs({ q: trimmed })}`);
        setHits(resp.hits);
      } catch {
        setHits([]); // search is best-effort — never block the palette
      } finally {
        setSearching(false);
      }
    }, 180);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [query]);

  function run(action: () => void) {
    setOpen(false);
    // let the dialog exit before mutating the DOM underneath
    window.setTimeout(action, 80);
  }

  function openHit(hit: SearchHit) {
    rememberHit(hit);
    run(() => {
      if (hit.type === "person" && hit.personId) {
        // People CRM deep link: the hash seeds Profile 360 on a fresh mount;
        // the event opens it when the module is already mounted.
        window.location.hash = `#/people/${hit.personId}`;
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent("chms:person:open", { detail: hit.personId }));
        }, 120);
      }
      onNavigate(hit.module);
    });
  }

  const mods = modulesFor(user); // same permission filter as the sidebar
  // Shepherd AI entry: visible when the user's module matrix grants the AI module
  const canOpenShepherd = moduleLevel(user, "ai") >= 1;
  const trimmed = query.trim();
  const showRecords = trimmed.length >= 2;
  const recordHits = hits ?? [];

  return (
    <CommandDialog open={open} onOpenChange={setOpen} title="Command palette" description="Search records, modules and actions">
      <CommandInput placeholder="Search people, events, documents, modules…" value={query} onValueChange={setQuery} />
      <CommandList className="max-h-[420px] scroll-slim">
        <CommandEmpty>
          {searching
            ? "Searching…"
            : showRecords
              ? "No matching records or commands."
              : "No matching commands."}
        </CommandEmpty>

        {showRecords ? (
          <>
            {searching ? (
              <div className="flex items-center gap-2 px-4 py-2 text-xs text-ink-muted" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Searching records…
              </div>
            ) : recordHits.length > 0 ? (
              <CommandGroup heading="Records">
                {recordHits.map((hit) => {
                  const Icon = TYPE_ICON[hit.type] ?? Search;
                  return (
                    <CommandItem
                      key={`${hit.type}-${hit.id}`}
                      value={`record ${hit.title} ${hit.subtitle ?? ""} ${TYPE_LABEL[hit.type]}`}
                      onSelect={() => openHit(hit)}
                    >
                      <Icon className="text-ink-muted" aria-hidden />
                      <span className="min-w-0 truncate">{hit.title}</span>
                      {hit.subtitle ? (
                        <span className="ml-2 hidden min-w-0 truncate text-xs text-ink-muted sm:inline">{hit.subtitle}</span>
                      ) : null}
                      <span className="ml-auto text-[10px] uppercase tracking-wider text-ink-muted">{TYPE_LABEL[hit.type]}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ) : null}
            <CommandSeparator />
          </>
        ) : recents.length > 0 ? (
          <>
            <CommandGroup heading="Recent">
              {recents.map((hit) => {
                const Icon = TYPE_ICON[hit.type] ?? Search;
                return (
                  <CommandItem
                    key={`recent-${hit.type}-${hit.id}`}
                    value={`recent ${hit.title} ${hit.subtitle ?? ""} ${TYPE_LABEL[hit.type]}`}
                    onSelect={() => openHit(hit)}
                  >
                    <Icon className="text-ink-muted" aria-hidden />
                    <span className="min-w-0 truncate">{hit.title}</span>
                    <span className="ml-auto text-[10px] uppercase tracking-wider text-ink-muted">{TYPE_LABEL[hit.type]}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
            <CommandSeparator />
          </>
        ) : null}

        {GROUP_ORDER.map((group) => {
          const items = mods.filter((m) => m.group === group);
          if (!items.length) return null;
          return (
            <CommandGroup key={group} heading={GROUP_LABELS[group]}>
              {items.map((m) => {
                const Icon = m.icon;
                return (
                  <CommandItem
                    key={m.key}
                    value={`${m.label} ${m.key}`}
                    onSelect={() => run(() => onNavigate(m.key))}
                  >
                    <Icon className="text-ink-muted" aria-hidden />
                    <span>{m.label}</span>
                    <span className="ml-auto text-[10px] uppercase tracking-wider text-ink-muted">Module</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          );
        })}

        <CommandSeparator />
        <CommandGroup heading="Appearance">
          <CommandItem
            value="theme match system"
            onSelect={() => run(() => window.dispatchEvent(new CustomEvent("chms:theme:set", { detail: "system" })))}
          >
            <Monitor className="text-ink-muted" aria-hidden /> Match system theme
            <span className="ml-auto text-[10px] uppercase tracking-wider text-ink-muted">Theme</span>
          </CommandItem>
          {THEMES.map((t) => (
            <CommandItem
              key={t.key}
              value={`theme ${t.label} ${t.hint}`}
              onSelect={() => run(() => window.dispatchEvent(new CustomEvent("chms:theme:set", { detail: t.key })))}
            >
              <Palette className="text-ink-muted" aria-hidden />
              {t.label}
              <span className="ml-auto text-[10px] uppercase tracking-wider text-ink-muted">Theme</span>
            </CommandItem>
          ))}
        </CommandGroup>

        {canOpenShepherd ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Assistant">
              <CommandItem
                value="ask shepherd ai assistant"
                onSelect={() => run(() => window.dispatchEvent(new CustomEvent("chms:ai:open")))}
              >
                <Sparkles className="text-ink-muted" aria-hidden /> Ask Shepherd
                <span className="ml-auto text-[10px] uppercase tracking-wider text-ink-muted">AI</span>
              </CommandItem>
            </CommandGroup>
          </>
        ) : null}

        <CommandSeparator />
        <CommandGroup heading="Session">
          <CommandItem value="sign out logout" onSelect={() => run(onLogout)}>
            <LogOut className="text-ink-muted" aria-hidden /> Sign out
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
