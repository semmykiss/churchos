"use client";

/**
 * AppRoot — session bootstrap, login gate, module switching.
 * Also: theme persistence (per-user), and single-use deep-link auth
 * (?magic=<token> sign-in, ?reset=<token> password reset) parsed once on boot.
 */
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { SessionUser } from "@/lib/types";
import { toast } from "sonner";
import LoginScreen from "@/components/app/login-screen";
import AppShell from "@/components/app/app-shell";
import PartnerRoot from "@/components/partner/partner-root";
import { modulesFor } from "@/components/app/module-registry";
import { LoadingBlock } from "@/components/app/shared";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider, useTheme, parseUserTheme } from "@/components/app/theme/theme";
import { ensureServiceWorker } from "@/components/app/pwa/push";
import { useOfflineCache } from "@/components/app/pwa/offline-cache";
import ResetPasswordScreen from "@/components/app/reset-password-screen";

// People CRM Phase 7 — public visitor connect card (#/connect/:slug),
// lazy-loaded so it never affects any other surface's bundle.
const ConnectForm = dynamic(
  () => import("@/components/public/connect-form").then((m) => m.ConnectForm),
  { ssr: false }
);

// Tenant onboarding — the signup wizard is lazy-loaded so it never affects
// the initial bundle of any other surface (same pattern as Shepherd's launcher).
const SignupWizard = dynamic(() => import("@/components/app/signup/SignupWizard"), { ssr: false });

// Shepherd AI — the single additive element in the root layout (spec §10):
// lazy-loaded so it never affects any other module's initial bundle.
const AiLauncherButton = dynamic(() => import("@/components/app/ai-assistant/AiLauncherButton"), { ssr: false });

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 },
  },
});

function Inner() {
  const theme = useTheme();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [booting, setBooting] = useState(true);
  // Restore/persist each user's last-viewed records for offline reads.
  useOfflineCache(queryClient, user?.userId);
  // Hash deep-links: #/people/:id opens straight into the People CRM profile —
  // the module itself reads the id from the hash on mount. The FIRST path
  // segment is the module key, so #/people/123 restores "people" on refresh.
  const [active, setActive] = useState(() =>
    typeof window !== "undefined" && moduleForHashValue() ? (moduleForHashValue() as string) : "dashboard"
  );
  const [view, setView] = useState<"church" | "partner" | "signup">("church");

  function moduleForHashValue(): string | null {
    if (typeof window === "undefined") return null;
    // Parse the first segment of any #/module/... hash (e.g. #/people/123 → people).
    const m = /^#\/([A-Za-z0-9_-]+)/.exec(window.location.hash);
    return m ? m[1] : null;
  }

  const moduleForHash = () => moduleForHashValue();

  // Navigate to a module AND persist the key in the URL hash so a browser
  // refresh restores the same module instead of resetting to Home.
  function navigate(key: string) {
    setActive(key);
    if (typeof window !== "undefined") {
      const target = `#/${key}`;
      if (window.location.hash !== target) {
        window.history.pushState(null, "", window.location.pathname + window.location.search + target);
      }
    }
  }

  // Deep-link auth states (single-use tokens from email-style links)
  const [resetToken, setResetToken] = useState<string | null>(null);
  // Phase 7: #/connect/:slug → public connect card (no auth required)
  const [connectSlug, setConnectSlug] = useState<string | null>(null);
  const [magicBusy, setMagicBusy] = useState(false);
  const [magicError, setMagicError] = useState<string | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  const magicGuard = useRef(false);

  const readConnectHash = () => {
    if (typeof window === "undefined") return null;
    return /^#\/connect\/([A-Za-z0-9-]+)/.exec(window.location.hash)?.[1] ?? null;
  };

  useEffect(() => {
    setConnectSlug(readConnectHash());
    const onHash = () => setConnectSlug(readConnectHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  function afterLogin(u: SessionUser) {
    const mods = modulesFor(u);
    const h = moduleForHash();
    setActive(h && mods.some((m) => m.key === h) ? h : mods[0]?.key ?? "portal");
    setUser(u);
    theme.attachUser(parseUserTheme(u.preferences));
  }

  useEffect(() => {
    // Parse single-use tokens once, then scrub them from the URL immediately
    // so links don't linger in the address bar or browser history.
    const params = new URLSearchParams(window.location.search);
    const magic = params.get("magic");
    const reset = params.get("reset");
    const partnerView = params.get("partner");
    const impNotice = params.get("impersonation");
    if (magic || reset || partnerView || impNotice) {
      window.history.replaceState({}, "", window.location.pathname);
    }

    // Exit-support-session lands here with the partner console deep link —
    // the partner cookie was never touched, so the console restores itself.
    if (partnerView === "console") setView("partner");
    // A failed/expired impersonation ticket redirects back with a notice.
    if (impNotice === "error") {
      toast.error("That support sign-in link is invalid or expired. Ask the partner to start again.");
    }

    if (reset) setResetToken(reset);
    if (magic && !magicGuard.current) {
      magicGuard.current = true;
      setMagicBusy(true);
      api
        .post<{ user?: SessionUser; mfaRequired?: boolean; challenge?: string }>("/auth/magic-verify", { token: magic })
        .then((res) => {
          if (res.mfaRequired && res.challenge) setMfaChallenge(res.challenge);
          else if (res.user) afterLogin(res.user);
          else setMagicError("This sign-in link is invalid, already used, or expired. Request a fresh one below.");
        })
        .catch(() => setMagicError("This sign-in link is invalid, already used, or expired. Request a fresh one below."))
        .finally(() => setMagicBusy(false));
    }

    api.get<{ user: SessionUser | null }>("/auth/me")
      .then((res) => {
        setUser(res.user);
        if (res.user) {
          const mods = modulesFor(res.user);
          const h = moduleForHash();
          setActive(h && mods.some((m) => m.key === h) ? h : mods[0]?.key ?? "portal");
          theme.attachUser(parseUserTheme(res.user.preferences));
          // PWA: register the service worker once a session exists (push + install)
          void ensureServiceWorker();
        }
      })
      .catch(() => setUser(null))
      .finally(() => setBooting(false));
     
  }, []);

  // Access-control changes (role edits, assignments) dispatch this event so the
  // session + navigation refresh immediately without a full page reload.
  useEffect(() => {
    const refresh = () => {
      api.get<{ user: SessionUser | null }>("/auth/me")
        .then((res) => setUser(res.user))
        .catch(() => {});
    };
    window.addEventListener("chms:session-refresh", refresh);
    return () => window.removeEventListener("chms:session-refresh", refresh);
  }, []);

  // Hash-driven module navigation (e.g. the profile's Giving tab links to
  // #/giving). The first hash segment is the module key; People's internal
  // #/people/:id deep links keep working untouched.
  useEffect(() => {
    const onNav = () => {
      const m = moduleForHashValue();
      if (m) setActive(m);
    };
    window.addEventListener("hashchange", onNav);
    // pushState navigation also needs popstate so back/forward restores the module.
    window.addEventListener("popstate", onNav);
    return () => {
      window.removeEventListener("hashchange", onNav);
      window.removeEventListener("popstate", onNav);
    };
  }, []);

  async function logout() {
    try {
      await api.post("/auth/logout");
    } finally {
      theme.detachUser();
      queryClient.clear();
      setUser(null);
      setActive("dashboard");
    }
  }

  if (booting || magicBusy) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadingBlock label={magicBusy ? "Signing you in…" : "Starting ChurchOS…"} />
      </div>
    );
  }

  // Phase 7 — public connect card renders for everyone (guests have no session;
  // staff can preview it too). Sits above the auth gate by design.
  if (connectSlug) {
    return (
      <ConnectForm
        slug={connectSlug}
        onExit={() => {
          window.history.replaceState({}, "", window.location.pathname);
          setConnectSlug(null);
        }}
      />
    );
  }

  // A reset link must always win over an existing session: the holder may be
  // signed in with a temporary password they no longer have (the app-wide
  // forced-change dialog is otherwise impossible to escape). Resetting also
  // revokes every session, so we drop the local session when it completes.
  if (resetToken) {
    return (
      <ResetPasswordScreen
        token={resetToken}
        onDone={() => {
          setResetToken(null);
          setUser(null);
          theme.detachUser();
          queryClient.clear();
          void api.post("/auth/logout").catch(() => undefined);
        }}
      />
    );
  }

  if (!user) {
    if (view === "signup") {
      return <SignupWizard onBack={() => setView("church")} />;
    }
    if (view === "partner") {
      return <PartnerRoot onBack={() => setView("church")} />;
    }
    return (
      <LoginScreen
        onLogin={afterLogin}
        onPartner={() => setView("partner")}
        onSignup={() => setView("signup")}
        initialNotice={magicError ?? undefined}
        initialMfaChallenge={mfaChallenge ?? undefined}
        onMfaChallengeConsumed={() => setMfaChallenge(null)}
      />
    );
  }

  const mods = modulesFor(user);
  // Crash-proofing: a session with zero visible modules (e.g. every module
  // switched off for the role) must not dereference mods[0].component — show
  // a clear "no access" state with a way out instead.
  if (!mods.length) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="font-display text-lg font-bold text-ink">No modules are available on your account yet</p>
        <p className="max-w-sm text-sm text-ink-muted">
          Ask a church administrator to assign you a role, then sign in again to see your modules.
        </p>
        <Button variant="outline" onClick={() => void logout()}>
          Sign out
        </Button>
      </div>
    );
  }
  const Current = (mods.find((m) => m.key === active) ?? mods[0]).component;

  return (
    <>
      <AppShell user={user} active={active} onNavigate={navigate} onLogout={logout}>
        <Current key={active} user={user} />
      </AppShell>
      <AiLauncherButton user={user} module={active} />
    </>
  );
}

export default function AppRoot() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <Inner />
        <Toaster position="top-right" richColors closeButton />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
