"use client";

/**
 * "Install app" button — appears when the browser fires beforeinstallprompt
 * (Chrome/Edge: not-yet-installed PWA after engagement heuristics). When the
 * prompt isn't available (already installed, Safari, unsupported), renders
 * nothing — no dead buttons.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let captured: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

// capture the one-and-only prompt event early (before any button mounts)
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    captured = e as BeforeInstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener("appinstalled", () => {
    captured = null;
    listeners.forEach((fn) => fn());
  });
}

export function useCanInstall(): boolean {
  const [canInstall, setCanInstall] = useState(!!captured);
  useEffect(() => {
    const fn = () => setCanInstall(!!captured);
    listeners.add(fn);
    fn();
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return canInstall;
}

export function InstallAppButton({ variant = "outline", className }: { variant?: "outline" | "ghost" | "default"; className?: string }) {
  const canInstall = useCanInstall();
  if (!canInstall) return null;
  return (
    <Button
      variant={variant}
      className={`gap-1.5 ${className ?? ""}`}
      onClick={async () => {
        if (!captured) return;
        await captured.prompt();
        const choice = await captured.userChoice;
        if (choice.outcome === "accepted") toast.success("Installing Grace ChMS…");
        captured = null;
        listeners.forEach((fn) => fn());
      }}
    >
      <Download className="h-4 w-4" aria-hidden /> Install app
    </Button>
  );
}
