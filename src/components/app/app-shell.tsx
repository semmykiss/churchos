"use client";

/**
 * App shell — TaskFlow layout (2026 reference style, adopted app-wide):
 * a floating white rounded sidebar (brand block, grouped nav, assistant card
 * in the promo slot) and a floating white rounded header bar (module title +
 * campus subtitle, pill search, circular bell, user chip with name + email)
 * both float on the soft gray canvas; content runs the full width of the
 * column (no center squeeze). Mobile swaps the sidebar for a labeled Sheet.
 * Keeps the ⌘K command palette, role-aware nav, notification bell, theme
 * switcher, page transitions, and the sticky-footer contract (mt-auto).
 */
import { useState, useEffect } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";
import { moduleLevel, type SessionUser } from "@/lib/types";
import { canDo } from "@/lib/types";
import { api } from "@/lib/api";
import { GROUP_LABELS, modulesFor, type ModuleDef } from "@/components/app/module-registry";
import NotificationBell from "@/components/app/notifications/notification-bell";
import { InstallAppButton } from "@/components/app/pwa/install-button";
import { useCommandPalette } from "@/components/app/command-palette";
import { useAiToolSchema } from "@/components/app/ai-assistant/hooks/useAiToolSchema";
import { ShepherdMark, ShepherdAvatar } from "@/components/app/ai-assistant/shepherd-logo";
import ProfileDialog from "@/components/app/profile/profile-dialog";
import ForcedPasswordDialog from "@/components/app/profile/forced-password-dialog";
import { ThemeSwitcher } from "@/components/app/theme/theme-switcher";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { PersonAvatar } from "@/components/app/shared";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CalendarRange, Church, HandCoins, House, KeyRound, LayoutDashboard, LogOut, MapPin, Menu,
  QrCode, Search, Settings, ShieldAlert, UserRound, Users, ChevronDown,
} from "lucide-react";
import { QrScanDialog } from "@/components/app/events/qr";
import { OfflineBadge } from "@/components/app/pwa/offline-cache";
import { toast } from "sonner";

interface ShellProps {
  user: SessionUser;
  active: string;
  onNavigate: (key: string) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export default function AppShell({ user, active, onNavigate, onLogout, children }: ShellProps) {
  const [navOpen, setNavOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [exitingSupport, setExitingSupport] = useState(false);
  const [orgLogoUrl, setOrgLogoUrl] = useState<string | null>(null);
  const reduce = useReducedMotion();
  const mods = modulesFor(user);
  const current: ModuleDef | undefined = mods.find((m) => m.key === active) ?? mods[0];
  // "Home" = the first module the user can see (dashboard when permitted —
  // MODULES order puts it first). One click from anywhere in the app.
  const homeKey = mods[0]?.key;
  const isHome = !!current && !!homeKey && current.key === homeKey;

  // Restore module state from URL hash on mount so refresh stays on current page
  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash;
    // Expect hash format: #/people/:id or #/events/:id etc.
    // Extract the module key from the hash (everything before any / or #)
    let restoredKey: string | undefined;
    if (hash) {
      const hashPath = hash.replace("#", "");
      const firstPart = hashPath.split("/")[0].trim();
      if (firstPart && mods.some((m) => m.key === firstPart)) {
        restoredKey = firstPart;
      }
    }
    // If we found a matching module key in the hash, navigate to it
    // but only if we're not already on that module (avoid infinite loop)
    if (restoredKey && active !== restoredKey) {
      onNavigate(restoredKey);
    }
  }, [active, onNavigate, mods]);

  const goHome = () => {
    // Home is a true reset: drop any in-module deep-link hash (#/people/:id)
    // so re-entering a module starts at its root, not the old record.
    if (typeof window !== "undefined" && window.location.hash) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    if (homeKey) onNavigate(homeKey);
  };
  const groups: ModuleDef["group"][] = ["overview", "ministry", "finance", "system"];
  const { openPalette, palette } = useCommandPalette(user, onNavigate, onLogout);
  // Shepherd surfaces (nav item + promo card) respect the SAME gate as the
  // floating launcher: church-level toggle ON + role matrix grants the module.
  // Without the toggle check these become dead buttons when the church has
  // the assistant switched off.
  const aiInfo = useAiToolSchema(true);
  const shepherdVisible = aiInfo.data?.enabled === true && moduleLevel(user, "ai") >= 1;
  const canCheckIn = canDo(user, "events.manage");

  async function handleScan(token: string) {
    try {
      if (canCheckIn) {
        const res = await api.post<{ message?: string }>("/events/check-in", { qrToken: token });
        toast.success(res.message ?? "Checked in.");
      } else {
        const ticket = await api.get<{ guestName?: string; eventName: string; status: string }>(
          `/public/tickets/${encodeURIComponent(token)}`,
        );
        toast.success(`${ticket.guestName ?? "Guest"} · ${ticket.eventName} · ${ticket.status}`);
      }
      setScanOpen(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not read that code.");
    }
  }

  // Partner support session — end it server-side and return to the console.
  async function exitSupportSession() {
    setExitingSupport(true);
    try {
      const res = await api.post<{ redirectTo?: string }>("/auth/impersonation/exit", {});
      window.location.href = res.redirectTo || "/";
    } catch {
      toast.error("Could not exit the support session. Try signing out instead.");
      setExitingSupport(false);
    }
  }

  // cross-module navigation requests (e.g. a notification click) hop through here
  useEffect(() => {
    const onNav = (e: Event) => {
      const key = (e as CustomEvent<string>).detail;
      if (typeof key === "string" && mods.some((m) => m.key === key)) onNavigate(key);
    };
    window.addEventListener("chms:navigate", onNav);
    return () => window.removeEventListener("chms:navigate", onNav);
  }, [mods, onNavigate]);

  // Church logo for the brand block — the stable branding URL is refreshed
  // periodically and immediately when a new logo is uploaded/removed.
  useEffect(() => {
    let stopped = false;
    const load = (fresh = false) => {
      api
        .get<{ found: boolean; logoUrl?: string | null }>("/branding/current")
        .then((res) => {
          if (stopped || !res.found) return;
          const url = res.logoUrl ?? null;
          setOrgLogoUrl(url && fresh ? `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}` : url);
        })
        .catch(() => {
          /* keep the placeholder mark */
        });
    };
    const onRefresh = () => load(true);
    load();
    window.addEventListener("chms:branding:refresh", onRefresh);
    const timer = window.setInterval(load, 4 * 60 * 1000);
    return () => {
      stopped = true;
      window.removeEventListener("chms:branding:refresh", onRefresh);
      window.clearInterval(timer);
    };
  }, []);

  /* Shared nav items (desktop rail + mobile sheet) — JSX render fn, not a component */
  function renderNavItems(onPicked?: () => void) {
    return (
      <>
        {groups.map((g) => {
          const items = mods.filter((m) => m.group === g);
          if (!items.length) return null;
          return (
            <div key={g} className="flex flex-col gap-0.5">
              <p className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted/80">
                {GROUP_LABELS[g]}
              </p>
              {items.map((m) => {
                const Icon = m.icon;
                const isActive = m.key === current?.key;
                return (
                  <button
                    key={m.key}
                    onClick={() => { onNavigate(m.key); onPicked?.(); }}
                    aria-current={isActive ? "page" : undefined}
                    title={m.label}
                    className={cn(
                      "flex h-10 w-full shrink-0 items-center gap-3 rounded-lg px-3 text-sm transition-all duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                      isActive
                        ? "bg-primary/10 font-semibold text-primary"
                        : "text-ink-secondary hover:bg-surface-sunken hover:text-ink"
                    )}
                  >
                    <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
                    <span className="truncate">{m.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })}

        {/* Ask Shepherd — additive AI-assistant entry (launcher decides visibility) */}
        {shepherdVisible ? (
          <div className="mt-2 border-t border-border/60 pt-2">
            <button
              onClick={() => { window.dispatchEvent(new CustomEvent("chms:ai:open")); onPicked?.(); }}
              className="flex h-10 w-full shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm text-ink-secondary transition-colors hover:bg-surface-sunken hover:text-ink outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
            >
              <ShepherdMark className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span className="truncate">Ask Shepherd</span>
            </button>
          </div>
        ) : null}
      </>
    );
  }

  /* Brand block (sidebar top / sheet top / header on mobile) — JSX render fn */
  function renderBrand(compact?: boolean) {
    return (
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary text-primary-foreground shadow-sm">
          {orgLogoUrl ? (
            <img src={orgLogoUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <Church className="h-4.5 w-4.5" aria-hidden />
          )}
        </span>
        <div className="min-w-0 leading-tight">
          <p className="truncate font-display text-sm font-bold tracking-[-0.01em] text-ink">{user.orgName}</p>
          {!compact ? (
            <p className="flex items-center gap-1 truncate text-[11px] text-ink-muted">
              <MapPin className="h-3 w-3 shrink-0" aria-hidden /> {user.campusName ?? "Main campus"}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  /* ── Mobile sheet nav ──────────────────────────────────────────────────── */
  const mobileNav = (
    <Sheet open={navOpen} onOpenChange={setNavOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-10 w-10 shrink-0 rounded-full bg-surface-sunken hover:bg-surface-sunken lg:hidden"
          aria-label="Open navigation"
        >
          <Menu className="h-5 w-5" aria-hidden />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 bg-surface p-0 text-sidebar-foreground">
        <SheetHeader className="border-b border-sidebar-border p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
        </SheetHeader>
        <div className="flex h-full flex-col">
          <div className="px-4 py-4">
            {renderBrand()}
          </div>
          <nav aria-label="Main navigation" className="flex-1 overflow-y-auto scroll-slim px-3 pb-4">
            {renderNavItems(() => setNavOpen(false))}
          </nav>
        </div>
      </SheetContent>
    </Sheet>
  );

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background">
      {palette}
      <OfflineBadge />

      <div className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col p-3 pb-24 sm:p-4 sm:pb-24 lg:pb-4">

        {/* Partner support session — unmistakable, always visible, one click out.
            Rendered only when the SERVER verified amr="impersonation" on the
            session (auth/me), never from client-side guesswork. */}
        {user.amr === "impersonation" ? (
          <div
            role="status"
            className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-warning/40 bg-warning-bg px-4 py-2.5 text-sm text-warning no-print"
          >
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden />
            <p className="min-w-0 flex-1">
              <span className="font-semibold">Partner support session.</span>{" "}
              Signed in as {user.name} ({user.email}) on behalf of {user.impersonator?.label ?? "ChurchOS support"} — every action is recorded in the audit log.
            </p>
            <Button
              size="sm"
              variant="outline"
              className="h-8 shrink-0 border-warning/40 bg-surface text-ink hover:bg-surface"
              disabled={exitingSupport}
              onClick={() => void exitSupportSession()}
            >
              {exitingSupport ? "Exiting…" : "Exit support session"}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-1 gap-3 sm:gap-4">

          {/* ── Desktop sidebar — floating white rounded panel ─────────────── */}
          <aside className="sticky top-4 z-30 hidden h-[calc(100dvh-2rem)] w-60 shrink-0 flex-col rounded-xl border border-border bg-surface shadow-xs lg:flex no-print">
            <div className="px-4 pb-2 pt-4">
              {renderBrand()}
            </div>

            <nav aria-label="Main navigation" className="flex-1 overflow-y-auto scroll-slim px-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {renderNavItems()}
            </nav>

            {/* Assistant promo card — the sidebar's bottom slot */}
            {shepherdVisible ? (
              <div className="px-3 pb-3">
                <button
                  onClick={() => window.dispatchEvent(new CustomEvent("chms:ai:open"))}
                  aria-label="Ask Shepherd — AI assistant"
                  className="flex w-full items-center gap-3 rounded-xl bg-primary/8 p-3 text-left transition-colors hover:bg-primary/12 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                >
                  <ShepherdAvatar size="md" />
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate text-sm font-semibold text-ink">Ask Shepherd</span>
                    <span className="block truncate text-[11px] text-ink-muted">Your AI church assistant</span>
                  </span>
                </button>
              </div>
            ) : null}
          </aside>

          {/* ── Right column: header · content · footer ────────────────────── */}
          <div className="flex min-w-0 flex-1 flex-col gap-3 sm:gap-4">

            {/* Sticky scrim wrapper — opaque canvas strip so scrolled content never
                peeks through the gap above the floating rounded header */}
            <div className="sticky top-0 z-40 -mt-3 bg-background pb-1 pt-3 no-print sm:-mt-4 sm:pt-4">
              <header className="flex h-16 shrink-0 items-center gap-2 rounded-xl border border-border bg-surface px-3 shadow-xs sm:px-4">
              {mobileNav}

              {/* Home — always visible, every breakpoint: one click from any
                  module back to the landing module (clears deep-link hashes). */}
              <button
                type="button"
                onClick={goHome}
                aria-label="Go home"
                aria-current={isHome ? "page" : undefined}
                title="Home"
                className={cn(
                  "flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-ink-secondary transition-all hover:bg-surface-sunken hover:text-ink hover:shadow-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                  isHome && "text-primary",
                )}
              >
                <House className="h-4.5 w-4.5" aria-hidden />
              </button>

              {/* Mobile brand (sidebar is hidden) */}
              <button
                type="button"
                onClick={() => mods[0] && onNavigate(mods[0].key)}
                className="flex items-center outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 rounded-xl lg:hidden"
                aria-label="Go to home module"
              >
                {renderBrand(true)}
              </button>

              {/* Desktop: module title + breadcrumb subtitle (Home › group) */}
              <div className="hidden min-w-0 leading-tight lg:block">
                <p className="truncate font-display text-[15px] font-bold tracking-[-0.01em] text-ink">
                  {current?.label}
                </p>
                <p className="truncate text-[11px] text-ink-muted">
                  {current ? (
                    isHome ? (
                      GROUP_LABELS[current.group]
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={goHome}
                          className="font-medium text-primary hover:underline"
                        >
                          Home
                        </button>
                        <span aria-hidden> › </span>
                        {GROUP_LABELS[current.group]}
                      </>
                    )
                  ) : (
                    ""
                  )}
                </p>
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-2">
                {/* Global search / command palette trigger */}
                <button
                  type="button"
                  onClick={openPalette}
                  className="hidden h-10 w-56 items-center gap-2 rounded-lg bg-surface-sunken px-4 text-sm text-ink-muted transition-colors hover:bg-surface-sunken/70 lg:flex xl:w-80"
                  aria-label="Open command palette (Ctrl+K)"
                >
                  <Search className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="flex-1 text-left">Search here…</span>
                  <kbd className="rounded-md bg-surface px-2 py-0.5 font-mono text-[11px] font-medium text-ink-muted shadow-sm">
                    ⌘K
                  </kbd>
                </button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={openPalette}
                  className="h-10 w-10 rounded-full bg-surface-sunken hover:bg-surface-sunken lg:hidden"
                  aria-label="Search (Ctrl+K)"
                >
                  <Search className="h-4.5 w-4.5" aria-hidden />
                </Button>

                <NotificationBell className="h-10 w-10 rounded-full bg-surface-sunken hover:bg-surface-sunken hover:shadow-md" />

                {/* PWA install — only renders when the browser offers the prompt */}
                <InstallAppButton variant="ghost" className="h-10 rounded-full bg-surface-sunken hover:bg-surface-sunken" />

                {/* User chip — avatar + name + email (TaskFlow profile chip) */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      className="h-10 gap-2.5 rounded-lg bg-surface-sunken pl-1.5 pr-2 hover:bg-surface-sunken hover:shadow-md"
                      aria-label="Account menu"
                    >
                      <PersonAvatar name={user.name} src={user.photoUrl ?? null} className="h-8 w-8 text-[11px]" />
                      <span className="hidden text-left leading-tight sm:block">
                        <span className="block max-w-36 truncate text-sm font-semibold text-ink">{user.name}</span>
                        <span className="block max-w-40 truncate text-[11px] text-ink-muted">{user.email}</span>
                      </span>
                      <ChevronDown className="hidden h-3.5 w-3.5 text-ink-muted sm:block" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64 rounded-2xl">
                    <DropdownMenuLabel asChild>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(true);
                          // Radix menus don't auto-close on label clicks — dismiss it
                          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
                        }}
                        className="block w-full cursor-pointer rounded-lg text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label="Open my profile"
                      >
                        <p className="text-sm font-medium text-ink">{user.name}</p>
                        <p className="truncate text-xs font-normal text-ink-muted">{user.email}</p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {user.roleNames.map((r) => (
                            <span key={r} className="rounded-full bg-primary/8 px-2 py-0.5 text-[11px] font-semibold text-ink-secondary">
                              {r}
                            </span>
                          ))}
                        </div>
                        <p className="mt-1.5 text-[11px] font-medium text-primary">View & edit my profile →</p>
                      </button>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    <div className="px-1 pb-1">
                      <ThemeSwitcher />
                    </div>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={goHome} className="rounded-xl">
                      <House className="h-4 w-4" aria-hidden /> Home
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setProfileOpen(true)} className="rounded-xl">
                      <UserRound className="h-4 w-4" aria-hidden /> My profile
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setProfileOpen(true)} className="rounded-xl">
                      <KeyRound className="h-4 w-4" aria-hidden /> Change password
                    </DropdownMenuItem>
                    {canDo(user, "admin.view") ? (
                      <DropdownMenuItem onClick={() => onNavigate("admin")} className="rounded-xl">
                        <Settings className="h-4 w-4" aria-hidden /> Administration
                      </DropdownMenuItem>
                    ) : null}
                    {canDo(user, "portal.use") ? (
                      <DropdownMenuItem onClick={() => onNavigate("portal")} className="rounded-xl">
                        <UserRound className="h-4 w-4" aria-hidden /> My Portal
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={onLogout} className="rounded-xl text-danger focus:text-danger">
                      <LogOut className="h-4 w-4" aria-hidden /> Sign out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              </header>
            </div>

            {/* Module content — page transition: fade + 8px slide (fade-only under reduced motion) */}
            <main className="min-w-0 flex-1">
              <motion.div
                key={active}
                initial={{ opacity: 0, y: reduce ? 0 : 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: reduce ? 0.12 : 0.16, ease: "easeOut" }}
              >
                {children}
              </motion.div>
            </main>

            {/* Sticky footer (mt-auto pins it to the bottom on short pages) */}
            <footer className="mt-auto hidden no-print lg:block">
              <div className="flex flex-col items-center justify-between gap-1.5 px-1 pb-1 pt-1.5 text-[11px] text-ink-muted sm:flex-row">
                <p>ChurchOS · Church management workspace</p>
                <p>Signed in as {user.name} · {user.roleNames.join(", ")}</p>
              </div>
            </footer>
          </div>
        </div>
      </div>
      <ProfileDialog open={profileOpen} onClose={() => setProfileOpen(false)} user={user} />
      {/* Support sessions must never be forced to change the owner's password:
          an owner who has not signed in yet still has mustChangePassword set,
          and the partner does not know (and should not set) their password.
          The banner's one-click exit is the way out of a support session. */}
      {user.mustChangePassword && user.amr !== "impersonation" ? (
        <ForcedPasswordDialog email={user.email} onLogout={onLogout} />
      ) : null}

      {/* Mobile quick bar — native-app style bottom tabs with a scan action. */}
      <nav
        aria-label="Quick navigation"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden no-print"
      >
        <div className="mx-auto grid max-w-md grid-cols-5 items-center px-2 py-1.5">
          {([
            { key: "dashboard", label: "Home", icon: LayoutDashboard },
            { key: "calendar", label: "Calendar", icon: CalendarRange },
          ] as const).map((tab) => {
            const Icon = tab.icon;
            const available = mods.some((m) => m.key === tab.key);
            // Home always lands on the user's real home module (dashboard when
            // permitted, otherwise the first visible module) — never a dead tab.
            const isHomeTab = tab.key === "dashboard";
            return (
              <button
                key={tab.key}
                type="button"
                aria-label={tab.label}
                aria-current={(isHomeTab ? active === homeKey : active === tab.key) ? "page" : undefined}
                onClick={() => (isHomeTab ? goHome() : available ? onNavigate(tab.key) : setNavOpen(true))}
                className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium transition-colors ${(isHomeTab ? active === homeKey : active === tab.key) ? "text-primary" : "text-ink-muted"}`}
              >
                <Icon className="h-5 w-5" aria-hidden /> {tab.label}
              </button>
            );
          })}

          <div className="flex justify-center">
            <button
              type="button"
              aria-label="Scan a QR code"
              onClick={() => setScanOpen(true)}
              className="-mt-6 grid h-14 w-14 place-items-center rounded-full border-4 border-surface bg-primary text-primary-foreground shadow-lg transition-transform active:scale-95"
            >
              <QrCode className="h-6 w-6" aria-hidden />
            </button>
          </div>

          {([
            { key: "people", label: "People", icon: Users },
            { key: "giving", label: "Give", icon: HandCoins },
          ] as const).map((tab) => {
            const Icon = tab.icon;
            const available = mods.some((m) => m.key === tab.key);
            return (
              <button
                key={tab.key}
                type="button"
                aria-label={tab.label}
                aria-current={active === tab.key ? "page" : undefined}
                onClick={() => available ? onNavigate(tab.key) : setNavOpen(true)}
                className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium transition-colors ${active === tab.key ? "text-primary" : "text-ink-muted"}`}
              >
                <Icon className="h-5 w-5" aria-hidden /> {tab.label}
              </button>
            );
          })}
        </div>
      </nav>

      <QrScanDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        onToken={(token) => void handleScan(token)}
        title={canCheckIn ? "Scan a ticket" : "Look up a ticket"}
        description={canCheckIn
          ? "Point the camera at an attendee's QR code — each scan checks in one seat."
          : "Point the camera at a ticket code to see its event and status."}
      />
    </div>
  );
}
