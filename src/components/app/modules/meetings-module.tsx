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
import { EmptyState, ErrorBlock, LoadingBlock, PageHeader, StatCard, useApiQuery } from "@/components/app/shared";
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
import { Calendar, CalendarPlus, Radio, Users, Clock, Video, Ban, Pencil } from "lucide-react";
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

function accessBadge(m: MeetingRowDTO) {
  const map: Record<string, string> = {
    church_wide: "Church-wide",
    group: m.groupName ?? "Department",
    private: "Private",
  };
  return <Badge variant="outline" className="text-[10px]">{map[m.accessType] ?? m.accessType}</Badge>;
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
          <Button onClick={() => setCreateOpen(true)} disabled={!providerConfigured} title={providerConfigured ? "Schedule a meeting" : "Configure LiveKit first (see docs/meetings-module.md)"}>
            <CalendarPlus className="mr-2 h-4 w-4" aria-hidden /> Schedule meeting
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

      {/* stats + quick join */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Happening now" value={d?.live.length ?? 0} icon={Radio} tone="positive" />
        <StatCard label="Upcoming" value={d?.upcoming.length ?? 0} icon={Calendar} />
        <StatCard label="My invitations" value={d?.invited.length ?? 0} icon={Users} tone="warning" />
        <StatCard label="Past meetings" value={d?.past.length ?? 0} icon={Clock} />
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border p-4">
        <div className="min-w-60 flex-1 space-y-1.5">
          <Label htmlFor="join-id">Join with a meeting ID or link</Label>
          <Input id="join-id" value={joinId} onChange={(e) => setJoinId(e.target.value)} placeholder="e.g. cmwx… or https://…/meetings/cmwx…" />
        </div>
        <Button variant="outline" onClick={() => void quickJoin()} disabled={!joinId.trim() || !providerConfigured}>
          <Video className="mr-2 h-4 w-4" aria-hidden /> Join
        </Button>
      </div>

      {/* live */}
      <MeetingSection
        title="Happening now"
        icon={<Radio className="h-4 w-4 text-emerald-500" aria-hidden />}
        rows={d?.live ?? []}
        emptyLabel="No meetings are running right now."
        onJoin={(m) => void openRoom(m.id)}
        onOpen={setDetailId}
      />

      {/* invited */}
      {(d?.invited.length ?? 0) > 0 ? (
        <MeetingSection
          title="Invited to"
          icon={<Users className="h-4 w-4 text-amber-500" aria-hidden />}
          rows={d?.invited ?? []}
          emptyLabel=""
          onJoin={(m) => void openRoom(m.id)}
          onOpen={setDetailId}
        />
      ) : null}

      {/* upcoming */}
      <MeetingSection
        title="Upcoming"
        icon={<Calendar className="h-4 w-4 text-sky-500" aria-hidden />}
        rows={d?.upcoming ?? []}
        emptyLabel="Nothing scheduled — use Schedule meeting to plan the next one."
        onJoin={(m) => void openRoom(m.id)}
        onOpen={setDetailId}
      />

      {/* past */}
      <MeetingSection
        title="Past"
        icon={<Clock className="h-4 w-4 text-muted-foreground" aria-hidden />}
        rows={d?.past ?? []}
        emptyLabel="No completed meetings yet."
        onJoin={() => undefined as unknown as void}
        onOpen={setDetailId}
      />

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

function MeetingSection({ title, icon, rows, emptyLabel, onJoin, onOpen }: {
  title: string;
  icon: React.ReactNode;
  rows: MeetingRowDTO[];
  emptyLabel: string;
  onJoin: (m: MeetingRowDTO) => void;
  onOpen: (id: string) => void;
}) {
  if (rows.length === 0 && emptyLabel) {
    return (
      <div>
        <p className="mb-2 flex items-center gap-2 text-sm font-semibold">{icon} {title}</p>
        <EmptyState icon={Calendar} title={`No ${title.toLowerCase()}`} description={emptyLabel} />
      </div>
    );
  }
  if (rows.length === 0) return null;
  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold">{icon} {title}</p>
      <div className="space-y-2">
        {rows.map((m) => (
          <div key={m.id} className={cn("row-hover flex flex-col gap-2 rounded-xl border p-3.5 sm:flex-row sm:items-center sm:justify-between", m.status === "ongoing" && "border-emerald-400/60")}>
            <button type="button" onClick={() => onOpen(m.id)} className="min-w-0 flex-1 text-left">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {m.title}
                {statusBadge(m)}
                {accessBadge(m)}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {fmtDateTime(m.scheduledAt)} · {m.durationMins} mins · host {m.hostName ?? "—"}
                {m.recurrence && m.recurrence !== "none" ? ` · repeats ${m.recurrence}` : ""}
                {m.participantCount ? ` · ${m.participantCount} in call` : ""}
              </p>
            </button>
            <div className="flex shrink-0 items-center gap-2">
              {m.status !== "cancelled" && m.status !== "completed" ? (
                <Button size="sm" variant={canJoinNow(m) ? "default" : "outline"} disabled={!canJoinNow(m) || !m.isHost && m.accessType === "private" && m.myStatus === null} onClick={() => onJoin(m)}>
                  {m.status === "ongoing" ? "Join now" : canJoinNow(m) ? "Join" : "Open"}
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => onOpen(m.id)}>
                Details
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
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
      toast.success(`Meeting scheduled — ${res.invited} invited${res.emailed ? `, ${res.emailed} emailed` : ""}.`);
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

            <Separator />

            <div>
              <p className="mb-2 text-sm font-semibold">Participants</p>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border p-2 scroll-slim">
                {d.participants.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">
                      {p.role === "host" ? "👑 " : ""}
                      {p.name ?? "Member"} {p.isMe ? "(you)" : ""}
                    </span>
                    <Badge variant="outline" className="text-[10px]">{p.status}</Badge>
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
