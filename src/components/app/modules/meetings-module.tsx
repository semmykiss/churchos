"use client";

/**
 * Meetings module — LiveKit-powered audio/video conferencing dashboard:
 * live/upcoming/mine/invited/past sections, scheduler, meeting detail with
 * participant management, and the full-screen MeetingRoom.
 */

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { fmtDateTime } from "@/lib/types";
import type { SessionUser, MeetingRowDTO, MeetingsDashboardDTO, MeetingDetailDTO } from "@/lib/types";
import { ErrorBlock, LoadingBlock, PageHeader, StatCard, useApiQuery } from "@/components/app/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CalendarClock, CalendarPlus, Radio, Users, Clock, Video, Ban, Crown, Pencil, Repeat, UserRound, ArrowUpRight, Link2, ShieldCheck, Copy, Check, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import MeetingRoom from "@/components/app/meetings/meeting-room";

const CATEGORIES = [
  { value: "department", label: "Department meeting" },
  { value: "ministry", label: "Ministry meeting" },
  { value: "leadership", label: "Leadership meeting" },
  { value: "church_wide", label: "Church-wide meeting" },
  { value: "committee", label: "Committee meeting" },
  { value: "one_on_one", label: "One-on-one" },
  { value: "prayer", label: "Prayer meeting" },
  { value: "bible_study", label: "Bible study" },
  { value: "special", label: "Special meeting" },
] as const;

function statusBadge(m: MeetingRowDTO) {
  if (m.status === "ongoing") return <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">Happening now</Badge>;
  if (m.status === "cancelled") return <Badge variant="secondary">Cancelled</Badge>;
  if (m.status === "completed") return <Badge variant="secondary">Completed</Badge>;
  return <Badge variant="outline">Scheduled</Badge>;
}

function accessLabel(m: MeetingRowDTO): string {
  if (m.accessType === "church_wide") return "Church-wide";
  if (m.accessType === "group") return m.groupName ?? "Group";
  if (m.accessType === "private") return "Private";
  return m.accessType;
}

function startLabel(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const mins = Math.round(diff / 60_000);
  if (mins <= 0) return "Starting now";
  if (mins < 60) return `Starts in ${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `Starts in ${hrs} hr${hrs === 1 ? "" : "s"}`;
  const days = Math.round(hrs / 24);
  return `Starts in ${days} day${days === 1 ? "" : "s"}`;
}

/** Shareable guest link (external invitees, no ChurchOS account needed). */
function GuestLinkBox({ path }: { path: string }) {
  const [absolute, setAbsolute] = useState(path);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setAbsolute(`${window.location.origin}${path}`);
  }, [path]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(absolute);
      setCopied(true);
      toast.success("Guest link copied.");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy — select the link and copy it manually.");
    }
  }

  return (
    <div className="rounded-lg border border-border bg-muted/40 p-3">
      <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Link2 className="h-3.5 w-3.5" aria-hidden /> Guest link
      </p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-background px-2 py-1.5 text-xs">{absolute}</code>
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()} aria-label="Copy guest link">
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          <span className="ml-1.5 hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
        </Button>
        <Button type="button" size="icon" variant="ghost" asChild aria-label="Open guest page">
          <a href={path} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        </Button>
      </div>
      <p className="mt-1.5 text-[11px] text-muted-foreground">Anyone with this link can request to join. Access codes still apply.</p>
    </div>
  );
}


function MeetingStatusPill({ m }: { m: MeetingRowDTO }) {
  if (m.status === "ongoing") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden />
        Live
      </span>
    );
  }
  if (m.status === "cancelled") {
    return <span className="rounded-full bg-danger-bg px-2 py-0.5 text-[10px] font-semibold text-danger">Cancelled</span>;
  }
  if (m.status === "completed") {
    return <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-[10px] font-semibold text-ink-muted">Completed</span>;
  }
  return <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">Scheduled</span>;
}

function canJoinNow(m: MeetingRowDTO): boolean {
  if (m.status === "ongoing") return true;
  if (m.status !== "scheduled") return false;
  const start = new Date(m.scheduledAt).getTime();
  return Date.now() >= start - 10 * 60_000;
}

export default function MeetingsModule({ user }: { user: SessionUser }) {
  const queryClient = useQueryClient();
  const q = useApiQuery<MeetingsDashboardDTO>(["meetings"], "/meetings");
  const d = q.data;
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [joinId, setJoinId] = useState("");
  const [room, setRoom] = useState<{ detail: MeetingDetailDTO; token: string; wsUrl: string; identity: string } | null>(null);
  const [waitingJoin, setWaitingJoin] = useState<{ id: string; title: string } | null>(null);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ["meetings"] });

  async function openRoom(meetingId: string) {
    try {
      await api.post(`/meetings/${meetingId}/join`, {});
      const tokenRes = await api.get<{ token: string; url: string; identity: string; isHost: boolean }>(`/meetings/${meetingId}/token`);
      // refresh the detail so the room gets current participants/messages
      const detail = await api.get<MeetingDetailDTO>(`/meetings/${meetingId}`);
      setWaitingJoin(null);
      setRoom({ detail, token: tokenRes.token, wsUrl: tokenRes.url, identity: tokenRes.identity });
      invalidate();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Could not join the meeting.";
      if (/waiting room/i.test(message)) {
        const title = d ? [...d.live, ...d.upcoming, ...d.mine, ...d.invited].find((m) => m.id === meetingId)?.title : undefined;
        setWaitingJoin({ id: meetingId, title: title ?? "Meeting" });
        return;
      }
      toast.error(message);
    }
  }

  // While in the waiting room, poll until the host admits us, then enter.
  useEffect(() => {
    if (!waitingJoin) return;
    let stopped = false;
    let attempts = 0;
    const tick = async () => {
      attempts++;
      try {
        const tokenRes = await api.get<{ token: string; url: string; identity: string }>(`/meetings/${waitingJoin.id}/token`);
        const detail = await api.get<MeetingDetailDTO>(`/meetings/${waitingJoin.id}`);
        if (stopped) return;
        setWaitingJoin(null);
        setRoom({ detail, token: tokenRes.token, wsUrl: tokenRes.url, identity: tokenRes.identity });
        invalidate();
        toast.success("The host admitted you — joining now.");
      } catch (err) {
        if (stopped) return;
        const message = err instanceof ApiError ? err.message : "";
        // Still waiting → keep polling. Anything else (ended/cancelled) → stop.
        if (attempts > 3 && !/waiting room/i.test(message) && message) {
          setWaitingJoin(null);
          toast.error(message);
        }
      }
    };
    const timer = window.setInterval(() => void tick(), 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [waitingJoin]);

  async function quickJoin() {
    const id = joinId.trim();
    if (!id) return;
    // accept a full link or a bare id
    const meetingId = id.includes("/meetings/") ? id.split("/meetings/")[1]?.split(/[?#]/)[0] ?? id : id;
    await openRoom(meetingId);
    setJoinId("");
  }

  if (q.isLoading) return <LoadingBlock label="Loading meetings…" />;
  if (q.error) return <ErrorBlock error={q.error} />;

  const providerConfigured = d?.provider.configured === true;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Meetings"
        description="Department, ministry, leadership and church-wide audio/video meetings — schedule, host and join in one place."
        actions={
          <Button onClick={() => setCreateOpen(true)} disabled={!providerConfigured} className="gap-2" title={providerConfigured ? "Schedule a meeting" : "Configure LiveKit first (see docs/meetings-module.md)"}>
            <CalendarPlus className="h-4 w-4" aria-hidden /> Schedule meeting
          </Button>
        }
      />

      {!providerConfigured ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          <p className="font-semibold">Video conferencing is not configured yet.</p>
          <p className="mt-1">
            Set <code className="rounded bg-black/10 px-1 dark:bg-white/10">LIVEKIT_URL</code>,{" "}
            <code className="rounded bg-black/10 px-1 dark:bg-white/10">LIVEKIT_API_KEY</code> and{" "}
            <code className="rounded bg-black/10 px-1 dark:bg-white/10">LIVEKIT_API_SECRET</code> in the environment (LiveKit Cloud free tier or a
            self-hosted server), then restart. Setup guide: <code className="rounded bg-black/10 px-1 dark:bg-white/10">docs/meetings-module.md</code>.
          </p>
        </div>
      ) : null}

      {/* Quick join — one compact control strip, always above the fold */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-xs md:flex-row md:items-center md:gap-5">
        <div className="flex items-center gap-3 md:w-64 md:shrink-0">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Video className="h-4.5 w-4.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">Join a meeting</p>
            <p className="text-xs text-ink-muted">Enter a meeting ID or invite link</p>
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
            <Input
              id="join-id"
              value={joinId}
              onChange={(e) => setJoinId(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void quickJoin(); }}
              placeholder="meeting ID or https://…/meetings/…"
              className="h-10 pl-9"
              aria-label="Meeting ID or link"
            />
          </div>
          <Button className="h-10 shrink-0 gap-2" onClick={() => void quickJoin()} disabled={!joinId.trim() || !providerConfigured}>
            <Video className="h-4 w-4" aria-hidden /> Join meeting
          </Button>
        </div>
      </div>

      {/* KPI tiles */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Happening now" value={d?.live.length ?? 0} sub="live right now" icon={Radio} tone="positive" />
        <StatCard label="Upcoming" value={d?.upcoming.length ?? 0} sub="scheduled" icon={CalendarClock} />
        <StatCard label="Invitations" value={d?.invited.length ?? 0} sub="awaiting response" icon={Users} tone="warning" />
        <StatCard label="Past meetings" value={d?.past.length ?? 0} sub="completed" icon={Clock} tone="violet" />
      </div>

      {/* Main content + right rail */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-7">
          <MeetingSection
            title="Happening now"
            icon={Radio}
            live
            rows={d?.live ?? []}
            emptyLabel="No meetings are running right now."
            onJoin={(m) => void openRoom(m.id)}
            onOpen={setDetailId}
          />
          <MeetingSection
            title="Upcoming"
            icon={CalendarClock}
            rows={d?.upcoming ?? []}
            emptyLabel="Nothing scheduled — use Schedule meeting to plan the next one."
            onJoin={(m) => void openRoom(m.id)}
            onOpen={setDetailId}
          />
          <MeetingSection
            title="Past"
            icon={Clock}
            rows={d?.past ?? []}
            emptyLabel="No completed meetings yet."
            onJoin={() => undefined as unknown as void}
            onOpen={setDetailId}
          />
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-border bg-surface p-4 shadow-xs">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-muted">Video service</p>
                <h2 className="mt-1 font-display text-base font-semibold tracking-[-0.01em] text-ink">LiveKit Cloud</h2>
              </div>
              <span className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold",
                providerConfigured ? "bg-success-bg text-success" : "bg-warning-bg text-warning",
              )}>
                <span className={cn("h-1.5 w-1.5 rounded-full", providerConfigured ? "bg-success" : "bg-warning")} aria-hidden />
                {providerConfigured ? "Connected" : "Not configured"}
              </span>
            </div>
            <dl className="mt-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-muted">Waiting room</dt>
                <dd className="font-medium text-ink">{providerConfigured ? "Per meeting" : "—"}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-muted">Join window</dt>
                <dd className="font-medium text-ink">10 min before</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-muted">Access</dt>
                <dd className="font-medium text-ink">Secure tokens</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-xl border border-border bg-surface p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-ink">
                <Users className="h-4 w-4 text-warning" aria-hidden /> Invitations
              </h2>
              <Badge variant="secondary">{d?.invited.length ?? 0}</Badge>
            </div>
            <div className="mt-3 space-y-1.5">
              {(d?.invited ?? []).length === 0 ? (
                <p className="rounded-lg bg-surface-sunken px-3 py-4 text-center text-xs leading-relaxed text-ink-muted">
                  You&apos;re all caught up — no pending invitations.
                </p>
              ) : (
                (d?.invited ?? []).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setDetailId(m.id)}
                    className="flex w-full items-center gap-2.5 rounded-lg border border-transparent px-2 py-2 text-left transition-colors outline-none hover:border-border hover:bg-surface-sunken focus-visible:ring-[3px] focus-visible:ring-ring/40"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning-bg text-warning">
                      <CalendarClock className="h-4 w-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{m.title}</span>
                      <span className="block truncate text-[11px] text-ink-muted">{fmtDateTime(m.scheduledAt)}</span>
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden />
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="rounded-xl border border-border bg-surface p-4 shadow-xs">
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-ink">
              <ShieldCheck className="h-4 w-4 text-primary" aria-hidden /> Meeting tips
            </h2>
            <ul className="mt-3 space-y-2.5 text-xs leading-relaxed text-ink-muted">
              <li className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden /> Joining opens 10 minutes before the scheduled start.</li>
              <li className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden /> Hosts admit people from the waiting room during the call.</li>
              <li className="flex gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" aria-hidden /> Recordings need egress storage configured on LiveKit.</li>
            </ul>
          </div>
        </aside>
      </div>

      <CreateMeetingDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={() => invalidate()} />
      <MeetingDetailDialog meetingId={detailId} onClosed={() => { setDetailId(null); invalidate(); }} onJoin={(id) => { setDetailId(null); void openRoom(id); }} />

      <Dialog open={!!waitingJoin} onOpenChange={(open) => { if (!open) setWaitingJoin(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="h-3 w-3 animate-pulse rounded-full bg-amber-500" aria-hidden />
              Waiting for the host
            </DialogTitle>
            <DialogDescription>
              You are in the waiting room for “{waitingJoin?.title}”. This dialog will enter the meeting automatically as soon as the host admits you.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWaitingJoin(null)}>Leave waiting room</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {room ? (
        <MeetingRoom
          detail={room.detail}
          token={room.token}
          wsUrl={room.wsUrl}
          identity={room.identity}
          onEnded={() => { setRoom(null); invalidate(); }}
          onClosed={() => setRoom(null)}
        />
      ) : null}
    </div>
  );
}

// ── section renderer ─────────────────────────────────────────────────────────

function MeetingSection({ title, icon: Icon, rows, emptyLabel, onJoin, onOpen, live }: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  rows: MeetingRowDTO[];
  emptyLabel: string;
  onJoin: (m: MeetingRowDTO) => void;
  onOpen: (id: string) => void;
  live?: boolean;
}) {
  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-sunken text-ink-secondary">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
          <div>
            <h2 className="font-display text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
            <p className="text-[11px] text-ink-muted">
              {rows.length === 0 ? "No meetings" : `${rows.length} meeting${rows.length === 1 ? "" : "s"}`}
            </p>
          </div>
        </div>
        {live && rows.length > 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden /> Live
          </span>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-dashed border-border-strong/60 bg-surface/60 px-4 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-ink-muted">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">No {title.toLowerCase()}</p>
            <p className="text-xs leading-relaxed text-ink-muted">{emptyLabel}</p>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {rows.map((m) => (
            <MeetingRow key={m.id} m={m} onJoin={onJoin} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}

function MeetingRow({ m, onJoin, onOpen }: { m: MeetingRowDTO; onJoin: (m: MeetingRowDTO) => void; onOpen: (id: string) => void }) {
  const live = m.status === "ongoing";
  const ended = m.status === "completed" || m.status === "cancelled";
  const starts = new Date(m.scheduledAt);
  const mon = starts.toLocaleDateString("en-US", { month: "short" }).toUpperCase();
  const day = starts.toLocaleDateString("en-US", { day: "2-digit" });
  const time = starts.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const joinable = !ended && canJoinNow(m);

  return (
    <article
      className={cn(
        "group flex gap-3 rounded-xl border bg-surface p-4 shadow-xs transition-all sm:gap-4",
        live ? "border-emerald-300/70 dark:border-emerald-500/40" : "border-border hover:border-border-strong hover:shadow-sm",
      )}
    >
      <div
        className={cn(
          "flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl border text-center",
          live
            ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300"
            : "border-border bg-surface-sunken text-ink",
        )}
      >
        <span className="text-[9px] font-bold uppercase tracking-[0.12em] opacity-70">{mon}</span>
        <span className="text-lg font-bold leading-none tabular-nums">{day}</span>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[15px] font-semibold text-ink">{m.title}</h3>
            <MeetingStatusPill m={m} />
            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-ink-muted">
              {accessLabel(m)}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" aria-hidden /> {time} · {m.durationMins} min
            </span>
            <span className="inline-flex items-center gap-1">
              <UserRound className="h-3.5 w-3.5" aria-hidden /> {m.hostName ?? "—"}
            </span>
            {m.groupName ? (
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5" aria-hidden /> {m.groupName}
              </span>
            ) : null}
            {m.recurrence && m.recurrence !== "none" ? (
              <span className="inline-flex items-center gap-1">
                <Repeat className="h-3.5 w-3.5" aria-hidden /> {m.recurrence}
              </span>
            ) : null}
          </div>
          {live && m.participantCount ? (
            <p className="mt-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">{m.participantCount} in the room</p>
          ) : !ended && !joinable ? (
            <p className="mt-1 text-[11px] font-medium text-primary">{startLabel(m.scheduledAt)}</p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {joinable ? (
            <Button size="sm" onClick={() => onJoin(m)} className="gap-1.5">
              <Video className="h-3.5 w-3.5" aria-hidden /> {live ? "Join now" : "Join"}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => onOpen(m.id)} className="gap-1.5">
            Details <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
      </div>
    </article>
  );
}

// ── scheduler ────────────────────────────────────────────────────────────────

interface PersonOption { id: string; firstName: string; lastName: string; email: string | null }

function CreateMeetingDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
  const pq = useApiQuery<{ items: PersonOption[] }>(["meetings", "people-pick"], "/people?pageSize=100", { enabled: open });
  const gq = useApiQuery<{ items: { id: string; name: string }[] }>(["meetings", "groups-pick"], "/groups?pageSize=100", { enabled: open });

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [agenda, setAgenda] = useState("");
  const [category, setCategory] = useState("department");
  const [groupId, setGroupId] = useState<string | null>(null);
  const [when, setWhen] = useState("");
  const [duration, setDuration] = useState("30");
  const [waitingRoom, setWaitingRoom] = useState(true);
  const [password, setPassword] = useState("");
  const [recordingEnabled, setRecordingEnabled] = useState(false);
  const [guestAccess, setGuestAccess] = useState(false);
  const [recurrence, setRecurrence] = useState("none");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const needsGroup = category === "department" || category === "ministry";
  const churchWideBlocked = category === "church_wide" && !isMeetingAdmin;
  function isMeetingAdmin() {
    // resolved via permission check server-side; here we just warn early
    return false;
  }

  function togglePerson(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!when) {
      toast.error("Pick a date and time.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<{ id: string; invited: number; emailed: number }>("/meetings", {
        title,
        description,
        agenda,
        category,
        groupId: needsGroup ? groupId : null,
        scheduledAt: new Date(when).toISOString(),
        durationMins: Number(duration),
        waitingRoom,
        password: password.trim() || null,
        recordingEnabled,
        guestAccess,
        recurrence,
        participantPersonIds: [...selected],
      });
      if (guestAccess) {
        const link = `${window.location.origin}/join/${res.id}`;
        let copied = false;
        try {
          await navigator.clipboard.writeText(link);
          copied = true;
        } catch {
          /* clipboard unavailable — toast shows the link instead */
        }
        toast.success(
          copied
            ? `Meeting scheduled — guest link copied to clipboard.`
            : `Meeting scheduled — share this guest link: ${link}`,
        );
      } else {
        toast.success(`Meeting scheduled — ${res.invited} invited${res.emailed ? `, ${res.emailed} emailed` : ""}.`);
      }
      onCreated();
      onOpenChange(false);
      setTitle("");
      setDescription("");
      setAgenda("");
      setSelected(new Set());
      setWhen("");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not schedule the meeting.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto scroll-slim">
        <DialogHeader>
          <DialogTitle>Schedule a meeting</DialogTitle>
          <DialogDescription>Pick the audience — access is enforced server-side when someone tries to join.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="mt-title">Title *</Label>
            <Input id="mt-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} placeholder="e.g. Media team weekly sync" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="mt-when">Date & start time *</Label>
              <Input id="mt-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mt-duration">Duration (minutes)</Label>
              <Input id="mt-duration" type="number" min={5} max={600} value={duration} onChange={(e) => setDuration(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Category</Label>
            <Select value={category} onValueChange={(v) => { setCategory(v); if (v !== "department" && v !== "ministry") setGroupId(null); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {CATEGORIES.map((c) => (
                  <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {needsGroup ? (
            <div className="space-y-1.5">
              <Label>Department / ministry *</Label>
              <Select value={groupId ?? ""} onValueChange={(v) => setGroupId(v)}>
                <SelectTrigger><SelectValue placeholder="Pick the group" /></SelectTrigger>
                <SelectContent>
                  {(gq.data?.items ?? []).map((g) => (
                    <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">Only this group's leader (HOD) or an administrator can schedule for it.</p>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="mt-desc">Description</Label>
            <Textarea id="mt-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mt-agenda">Agenda</Label>
            <Textarea id="mt-agenda" rows={3} value={agenda} onChange={(e) => setAgenda(e.target.value)} maxLength={2000} placeholder="One item per line — shown to participants in the meeting" />
          </div>

          {/* participants */}
          <div className="space-y-1.5">
            <Label>Invite members ({selected.size} selected)</Label>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border p-2 scroll-slim">
              {(pq.data?.items ?? []).map((p) => (
                <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-muted">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={selected.has(p.id)}
                    onChange={() => togglePerson(p.id)}
                  />
                  <span className="min-w-0 truncate">{p.firstName} {p.lastName}</span>
                  <span className="ml-auto truncate text-[10px] text-muted-foreground">{p.email ?? ""}</span>
                </label>
              ))}
              {pq.isLoading ? <p className="p-2 text-xs text-muted-foreground">Loading members…</p> : null}
            </div>
            <p className="text-[11px] text-muted-foreground">Invited members get an in-app notification and an email (when SMTP is active).</p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Waiting room</p>
                <p className="text-[11px] text-muted-foreground">Host admits participants manually</p>
              </div>
              <Switch checked={waitingRoom} onCheckedChange={setWaitingRoom} aria-label="Waiting room" />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Allow recording</p>
                <p className="text-[11px] text-muted-foreground">Host may start/stop; storage needs egress</p>
              </div>
              <Switch checked={recordingEnabled} onCheckedChange={setRecordingEnabled} aria-label="Allow recording" />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Guest access</p>
                <p className="text-[11px] text-muted-foreground">People outside the church may join</p>
              </div>
              <Switch checked={guestAccess} onCheckedChange={setGuestAccess} aria-label="Guest access" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mt-pass">Access code (optional)</Label>
              <Input id="mt-pass" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={30} placeholder="Required at join time" />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Repeats</Label>
              <Select value={recurrence} onValueChange={setRecurrence}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Does not repeat</SelectItem>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {churchWideBlocked ? (
            <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
              Church-wide meetings can only be created by meeting administrators.
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy || !title.trim() || (needsGroup && !groupId)}>
              {busy ? "Scheduling…" : "Schedule"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── meeting detail ───────────────────────────────────────────────────────────

function MeetingDetailDialog({ meetingId, onClosed, onJoin }: { meetingId: string | null; onClosed: () => void; onJoin: (id: string) => void }) {
  const q = useApiQuery<MeetingDetailDTO>(["meetings", meetingId], `/meetings/${meetingId}`, { enabled: !!meetingId });
  const [editOpen, setEditOpen] = useState(false);
  const [rescheduleWhen, setRescheduleWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const d = meetingId ? q.data : null;
  const m = d?.meeting;

  // Live roster: guests can land in the waiting room while the dialog is open.
  useEffect(() => {
    if (!meetingId) return;
    const timer = window.setInterval(() => void q.refetch(), 5000);
    return () => window.clearInterval(timer);
  }, [meetingId, q]);

  async function act(fn: () => Promise<unknown>, successMsg: string) {
    setBusy(true);
    try {
      await fn();
      toast.success(successMsg);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!meetingId} onOpenChange={(o) => { if (!o) onClosed(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto scroll-slim">
        {q.isLoading || !d || !m ? (
          <>
            {/* DialogContent must always contain a DialogTitle (a11y) — show it visually hidden while loading. */}
            <DialogHeader className="sr-only">
              <DialogTitle>Meeting details</DialogTitle>
              <DialogDescription>Loading meeting…</DialogDescription>
            </DialogHeader>
            <LoadingBlock label="Loading meeting…" />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">{m.title} {statusBadge(m)}</DialogTitle>
              <DialogDescription>
                {fmtDateTime(m.scheduledAt)} · {m.durationMins} mins · host {m.hostName ?? "—"}
                {m.groupName ? ` · ${m.groupName}` : ""}
              </DialogDescription>
            </DialogHeader>
            {m.description ? <p className="text-sm text-muted-foreground">{m.description}</p> : null}
            {m.agenda ? (
              <div className="rounded-lg border bg-muted/40 p-3">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Agenda</p>
                <ul className="list-inside list-disc space-y-0.5 text-sm">
                  {m.agenda.split("\n").filter(Boolean).map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </div>
            ) : null}

            {m.guestJoinPath ? <GuestLinkBox path={m.guestJoinPath} /> : null}

            <Separator />

            <div>
              <p className="mb-2 text-sm font-semibold">Participants</p>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2 scroll-slim">
                {d.participants.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">
                      {p.role === "host" ? <Crown className="mr-1 inline h-3.5 w-3.5 text-warning" aria-label="Host" /> : ""}
                      {p.name ?? "Member"} {p.isMe ? "(you)" : ""}
                    </span>
                    {m.isHost && p.status === "waiting" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => act(async () => {
                          await api.post(`/meetings/${m.id}/admit`, { participantId: p.id });
                          void q.refetch();
                        }, `${p.name ?? "Participant"} admitted.`)}
                      >
                        Admit
                      </Button>
                    ) : (
                      <Badge variant="outline" className="text-[10px]">{p.status}</Badge>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {d.recordings.length > 0 ? (
              <div>
                <p className="mb-2 text-sm font-semibold">Recordings</p>
                <div className="space-y-1.5 text-xs">
                  {d.recordings.map((r) => (
                    <div key={r.id} className="flex items-center justify-between rounded-md border px-2.5 py-1.5">
                      <span>{fmtDateTime(r.startedAt)}</span>
                      <Badge variant="outline">{r.status === "ready" ? "Ready" : r.status === "recording" ? "Recording…" : "No file (egress not configured)"}</Badge>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {m.isHost && m.status === "scheduled" ? (
              <div className="rounded-lg border p-3">
                <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><Pencil className="h-4 w-4" aria-hidden /> Reschedule</p>
                <div className="flex items-end gap-2">
                  <div className="flex-1 space-y-1.5">
                    <Label htmlFor="rs-when" className="text-xs">New date & time</Label>
                    <Input id="rs-when" type="datetime-local" value={rescheduleWhen} onChange={(e) => setRescheduleWhen(e.target.value)} />
                  </div>
                  <Button
                    size="sm"
                    disabled={busy || !rescheduleWhen}
                    onClick={() => act(async () => {
                      await api.patch(`/meetings/${m.id}`, { scheduledAt: new Date(rescheduleWhen).toISOString() });
                    }, "Meeting rescheduled — participants notified.")}
                  >
                    Save
                  </Button>
                </div>
              </div>
            ) : null}

            <DialogFooter className="flex-wrap gap-2">
              {m.isHost && m.status === "scheduled" ? (
                <Button variant="destructive" size="sm" disabled={busy} onClick={() => act(async () => { await api.post(`/meetings/${m.id}/cancel`); onClosed(); }, "Meeting cancelled.")}>
                  <Ban className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Cancel meeting
                </Button>
              ) : null}
              {canJoinNow(m) ? (
                <Button onClick={() => onJoin(m.id)} disabled={!d.provider.configured}>
                  <Video className="mr-2 h-4 w-4" aria-hidden /> {m.status === "ongoing" ? "Join now" : "Join"}
                </Button>
              ) : m.status === "scheduled" ? (
                <p className="text-xs text-muted-foreground">Joining opens 10 minutes before the start time.</p>
              ) : null}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
