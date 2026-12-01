"use client";

/**
 * People CRM — "Follow-ups" tab (additive, staff-facing).
 *
 * Two halves, both served by the EXISTING pipeline contract:
 *  1. Suggested follow-ups — rule-based signals (guest not contacted, absent
 *     4+ weeks, birthday this week, new without task). Staff tick people and
 *     turn them into real FollowUpTask rows assigned to themselves.
 *  2. My open tasks — the same rows the Pipeline module's "My tasks" shows
 *     (GET /pipeline/tasks, server-scoped), completable right here.
 *
 * The server re-checks permissions (people.edit for suggestions; the task
 * list is scope-privacy enforced in the service) — hiding this tab is
 * convenience, not security.
 */
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Cake, CalendarClock, CheckCircle2, HeartHandshake, SkipForward, Sparkles, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorBlock, LoadingBlock, PersonAvatar, StageBadge, useApiQuery } from "@/components/app/shared";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { dueLabel, errMessage, type FollowUpTask, type TasksResp } from "@/components/app/pipeline/pipeline-shared";
import type { ModuleProps } from "@/components/app/shared";

// ── API shapes ───────────────────────────────────────────────────────────────

type RuleKey = "guest_not_contacted" | "absent_4_weeks" | "birthday_this_week" | "new_no_task";

interface Suggestion {
  personId: string;
  firstName: string;
  lastName: string;
  photoUrl: string | null;
  lifecycleStage: string;
  rule: RuleKey;
  reason: string;
  suggestedTitle: string;
  detail: string | null;
}

const RULE_META: Record<RuleKey, { label: string; icon: React.ElementType; tone: string }> = {
  guest_not_contacted: { label: "Guest not contacted", icon: UserPlus, tone: "text-sky-600 dark:text-sky-400" },
  absent_4_weeks: { label: "Absent 4+ weeks", icon: CalendarClock, tone: "text-amber-600 dark:text-amber-400" },
  birthday_this_week: { label: "Birthday this week", icon: Cake, tone: "text-violet-600 dark:text-violet-400" },
  new_no_task: { label: "New — no follow-up", icon: Sparkles, tone: "text-emerald-600 dark:text-emerald-400" },
};

export function FollowUpsTab({ user, onOpenPerson, canEditPeople }: ModuleProps & {
  onOpenPerson: (id: string) => void;
  canEditPeople: boolean;
}) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const suggestionsQ = useApiQuery<{ items: Suggestion[] }>(
    ["pipeline", "followup-suggestions"],
    "/pipeline/followup-suggestions",
    { enabled: canEditPeople, staleTime: 60_000 } as const,
  );
  const tasksQ = useApiQuery<TasksResp>(["pipeline", "tasks", "own"], "/pipeline/tasks");
  const tasks = tasksQ.data?.items ?? [];
  const openTasks = tasks.filter((t) => t.status === "pending" || t.status === "overdue");

  const suggestions = useMemo(() => {
    const items = suggestionsQ.data?.items ?? [];
    // newest-per-rule grouping keeps the list scannable; birthday rows last
    const order: RuleKey[] = ["guest_not_contacted", "absent_4_weeks", "new_no_task", "birthday_this_week"];
    return [...items].sort((a, b) => order.indexOf(a.rule) - order.indexOf(b.rule));
  }, [suggestionsQ.data]);

  const toggle = (personId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(personId)) next.delete(personId);
      else next.add(personId);
      return next;
    });
  };

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [note, setNote] = useState("");

  async function createTasks() {
    if (!selected.size) return;
    setCreating(true);
    try {
      const byId = new Map(suggestions.map((s) => [s.personId, s] as const));
      // A typed note overrides the suggested title for ALL selected tasks
      // (it reads as one consistent follow-up, e.g. "Call about small groups").
      const sharedTitle = note.trim() || undefined;
      const tasks = [...selected].map((personId) => {
        const s = byId.get(personId);
        return { personId, rule: s?.rule, title: sharedTitle ?? s?.suggestedTitle };
      });
      const res = await api.post<{ created: { id: string }[]; skipped: { reason: string }[] }>(
        "/pipeline/followup-tasks",
        { tasks },
      );
      toast.success(
        `${res.created.length} follow-up task${res.created.length === 1 ? "" : "s"} created` +
          (res.skipped.length ? ` · ${res.skipped.length} skipped (already open)` : ""),
      );
      setSelected(new Set());
      setNote("");
      setConfirmOpen(false);
      void qc.invalidateQueries({ queryKey: ["pipeline"] });
    } catch (err) {
      toast.error(errMessage(err));
    } finally {
      setCreating(false);
    }
  }

  const [taskAction, setTaskAction] = useState<{ task: FollowUpTask; mode: "complete" | "skip" } | null>(null);
  const [outcome, setOutcome] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitTaskAction() {
    if (!taskAction) return;
    setBusy(true);
    try {
      await api.post(`/pipeline/tasks/${taskAction.task.id}/${taskAction.mode === "skip" ? "skip" : "complete"}`, {
        outcomeNote: outcome.trim() || undefined,
      });
      toast.success(taskAction.mode === "skip" ? "Task skipped." : "Task marked complete.");
      setTaskAction(null);
      setOutcome("");
      void qc.invalidateQueries({ queryKey: ["pipeline"] });
    } catch (err) {
      toast.error(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* ── My open tasks ── */}
      <section aria-label="My open follow-up tasks" className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">
            My open follow-ups
            <span className="ml-1.5 text-xs font-normal tabular-nums text-muted-foreground">{openTasks.length}</span>
          </h3>
          <span className="text-xs text-muted-foreground">Also lives in the Follow-up Pipeline module</span>
        </div>
        {tasksQ.isLoading ? (
          <LoadingBlock label="Loading tasks…" />
        ) : tasksQ.isError ? (
          <ErrorBlock error={tasksQ.error} />
        ) : openTasks.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-sm text-muted-foreground">
            Nothing assigned to you right now. Suggestions below can be turned into tasks.
          </p>
        ) : (
          <ul className="divide-y rounded-lg border" role="list">
            {openTasks.slice(0, 12).map((t) => (
              <li key={t.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="truncate text-sm font-medium hover:underline"
                    onClick={() => onOpenPerson(t.personId)}
                  >
                    {t.personName}
                  </button>
                  <span className="text-sm text-muted-foreground"> — {t.title}</span>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className={cn("tabular-nums", t.status === "overdue" && "font-medium text-destructive")}>
                      {dueLabel(t.dueDate)}
                    </span>
                    {t.sequenceName ? <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">{t.sequenceName}</Badge> : null}
                  </div>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => { setOutcome(""); setTaskAction({ task: t, mode: "complete" }); }}>
                    <CheckCircle2 className="h-3.5 w-3.5" /> Complete
                  </Button>
                  <Button size="sm" variant="ghost" className="h-8 gap-1.5" onClick={() => { setOutcome(""); setTaskAction({ task: t, mode: "skip" }); }}>
                    <SkipForward className="h-3.5 w-3.5" /> Skip
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── Suggestions ── */}
      {canEditPeople ? (
        <section aria-label="Suggested follow-ups" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">
              Suggested follow-ups
              <span className="ml-1.5 text-xs font-normal tabular-nums text-muted-foreground">
                {suggestionsQ.isLoading ? "" : suggestions.length}
              </span>
            </h3>
            {selected.size > 0 ? (
              <Button type="button" size="sm" onClick={() => setConfirmOpen(true)}>
                <HeartHandshake className="h-3.5 w-3.5" /> Create {selected.size} task{selected.size === 1 ? "" : "s"}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Rule-based nudges from live data — guests waiting too long, people drifting away, birthdays, newcomers.
            Anyone already being followed up is excluded. Tasks are assigned to you.
          </p>
          {suggestionsQ.isLoading ? (
            <div className="space-y-2" aria-hidden>
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14 w-full rounded-lg" />)}
            </div>
          ) : suggestionsQ.isError ? (
            <ErrorBlock error={suggestionsQ.error} />
          ) : suggestions.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="Everyone is followed up"
              description="No signals right now — every guest, newcomer and drifting member already has an open follow-up."
            />
          ) : (
            <ul className="divide-y rounded-lg border" role="list">
              {suggestions.map((s) => {
                const meta = RULE_META[s.rule];
                const Icon = meta.icon;
                const checked = selected.has(s.personId);
                return (
                  <li
                    key={`${s.personId}-${s.rule}`}
                    className={cn(
                      "flex items-start gap-3 px-3 py-2.5 transition-colors",
                      checked && "bg-primary/5",
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => toggle(s.personId)}
                      disabled={creating}
                      aria-label={`Create follow-up task for ${s.firstName} ${s.lastName}: ${meta.label}`}
                      className="mt-1"
                    />
                    <PersonAvatar name={`${s.firstName} ${s.lastName}`} src={s.photoUrl} className="h-8 w-8 text-[10px]" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          className="truncate text-sm font-medium hover:underline"
                          onClick={() => onOpenPerson(s.personId)}
                        >
                          {s.firstName} {s.lastName}
                        </button>
                        <StageBadge stage={s.lifecycleStage} />
                        <Badge variant="outline" className={cn("gap-1 border-transparent bg-muted px-1.5 py-0 text-[10px] font-normal", meta.tone)}>
                          <Icon className="h-3 w-3" aria-hidden /> {meta.label}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{s.reason}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {/* confirm task creation */}
      <Dialog open={confirmOpen} onOpenChange={(o) => !o && setConfirmOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create {selected.size} follow-up task{selected.size === 1 ? "" : "s"}?</DialogTitle>
            <DialogDescription>
              Tasks are assigned to you and appear in your Pipeline “My tasks” (and here). Due in 3 days by default.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="fu-note">Extra note (optional — overrides the suggested title)</Label>
            <Textarea
              id="fu-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Call about joining a small group"
              className="min-h-[72px]"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button type="button" disabled={creating} onClick={() => void createTasks()}>
              {creating ? "Creating…" : `Create ${selected.size} task${selected.size === 1 ? "" : "s"}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* complete / skip task dialog (same UX as the pipeline tab) */}
      <Dialog open={taskAction !== null} onOpenChange={(o) => !o && setTaskAction(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{taskAction?.mode === "skip" ? "Skip task" : "Mark task complete"}</DialogTitle>
            <DialogDescription>{taskAction ? `${taskAction.task.personName} — ${taskAction.task.title}` : ""}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="fu-outcome">Outcome note (optional)</Label>
            <Textarea
              id="fu-outcome"
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
              placeholder="What happened?"
              className="min-h-[80px]"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTaskAction(null)}>Cancel</Button>
            <Button
              variant={taskAction?.mode === "skip" ? "secondary" : "default"}
              disabled={busy}
              onClick={() => void submitTaskAction()}
            >
              {busy ? "Saving…" : taskAction?.mode === "skip" ? "Skip task" : "Mark complete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
