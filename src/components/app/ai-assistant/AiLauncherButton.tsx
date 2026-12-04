"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { ShepherdMark } from "./shepherd-logo";
import { useAiToolSchema } from "./hooks/useAiToolSchema";
import { moduleLevel } from "@/lib/types";
import type { SessionUser } from "@/lib/types";
import type { AiScreenContext } from "./types";

/**
 * AiLauncherButton — the ONLY element injected into the root app shell
 * (spec §10). Renders nothing when the church hasn't enabled the assistant.
 * The chat panel bundle is lazy-loaded on first open so every other module's
 * initial load is untouched.
 */

const AiChatPanel = dynamic(() => import("./AiChatPanel"), { ssr: false });

export default function AiLauncherButton({ user, module }: { user: SessionUser; module?: string }) {
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<AiScreenContext>({});
  const info = useAiToolSchema(true);

  function captureScreen(detail?: unknown): AiScreenContext {
    const d = detail && typeof detail === "object" ? (detail as Partial<AiScreenContext>) : {};
    const hash = typeof window === "undefined" ? "" : window.location.hash;
    return {
      module: d.module ?? module,
      pathname: d.pathname ?? (typeof window === "undefined" ? undefined : `${window.location.pathname}${hash}`),
      entityId: d.entityId ?? /^#\/people\/([\w-]+)/.exec(hash)?.[1] ?? null,
      tab: d.tab ?? null,
    };
  }

  // sidebar "Ask Shepherd" item + other surfaces dispatch this window event
  useEffect(() => {
    const onOpen = (e: Event) => {
      setScreen(captureScreen((e as CustomEvent).detail));
      setOpen(true);
    };
    window.addEventListener("chms:ai:open", onOpen);
    return () => window.removeEventListener("chms:ai:open", onOpen);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [module]);

  // Escape closes the panel
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // org toggle ON + the user's module matrix must grant the Shepherd AI module
  if (!info.data?.enabled || moduleLevel(user, "ai") < 1) return null;

  return (
    <>
      <button
        onClick={() => { setScreen(captureScreen()); setOpen((v) => !v); }}
        aria-label={open ? "Close AI assistant" : "Open AI assistant"}
        title={`${info.data.assistantName} — AI assistant`}
        className="fixed bottom-5 right-5 z-50 flex h-14 w-14 items-center justify-center rounded-full border border-border/60 brand-gradient text-primary-foreground shadow-lg transition-transform hover:scale-105 active:scale-95 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 no-print"
      >
        <ShepherdMark className="h-7 w-7" aria-hidden />
        {/* live presence pip */}
        <span className="absolute right-0.5 top-0.5 flex h-3 w-3" aria-hidden>
          <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 [animation:chms-mesh-a_6s_ease-in-out_infinite]" />
          <span className="relative inline-flex h-3 w-3 rounded-full border-2 border-background bg-emerald-500" />
        </span>
      </button>

      {open ? <AiChatPanel user={user} context={screen} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
