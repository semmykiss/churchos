"use client";

/**
 * Workflow builder — custom automations alongside the five fixed templates.
 * Definitions are JSON (org-scoped), versioned, schedulable, dry-runnable,
 * and execute only the actions the viewer configured — with the same
 * suppression rules as the built-in templates.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { useApiQuery, EmptyState, Section } from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowDown, ArrowUp, Clock, Play, Plus, RotateCcw, Save, Trash2, Workflow,
} from "lucide-react";
import { LIFECYCLE_STAGES, STAGE_LABELS } from "@/lib/types";
import { cn } from "@/lib/utils";

type StepType = "email" | "sms" | "task" | "tag" | "notify";
interface Step {
  type: StepType;
  subject?: string; body?: string; title?: string; tag?: string;
  delayMins?: number; onlyIfStage?: string;
}
interface Def {
  id: string;
  name: string;
  triggerType: string;
  triggerConfig: { stage?: string; days?: number; weeks?: number };
  conditions: { stage?: string; groupId?: string };
  steps: Step[];
  schedule: "manual" | "hourly" | "daily";
  isActive: boolean;
  version: number;
  versions: { version: number }[];
  lastRunAt: string | null;
  stats: { fired: number; suppressed: number; lastRunAt: string | null };
}
interface DefsResp {
  items: Def[];
  runs: { id: string; workflowName: string; subjectName: string; status: string; detail: string; at: string }[];
}
interface Preview {
  workflow: { name: string; trigger: string };
  people: { id: string; name: string; suppressed: string | null }[];
  steps: { type: string; detail: string; delayMins: number; onlyIfStage: string | null }[];
  note: string;
}

const TRIGGER_LABELS: Record<string, string> = {
  person_created: "A person is added",
  stage_is: "A person reaches a stage",
  birthday_soon: "A birthday is coming up",
  absent_weeks: "No attendance for weeks",
};
const STEP_LABELS: Record<StepType, string> = {
  email: "Send email", sms: "Send SMS", task: "Create follow-up task", tag: "Add tag", notify: "Notify staff",
};

const blank = (): Def => ({
  id: "",
  name: "",
  triggerType: "person_created",
  triggerConfig: {},
  conditions: {},
  steps: [{ type: "task", title: "Welcome and follow up" }],
  schedule: "manual",
  isActive: false,
  version: 0,
  versions: [],
  lastRunAt: null,
  stats: { fired: 0, suppressed: 0, lastRunAt: null },
});

export function WorkflowBuilderTab() {
  const qc = useQueryClient();
  const q = useApiQuery<DefsResp>(["workflow-builder", "defs"], "/workflows/defs");
  const defs = q.data?.items ?? [];
  const runs = q.data?.runs ?? [];
  const [editing, setEditing] = useState<Def | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["workflow-builder"] });

  async function save() {
    if (!editing) return;
    setBusy(true);
    try {
      const path = editing.id ? `/workflows/defs/${editing.id}` : "/workflows/defs";
      if (editing.id) await api.put(path, editing);
      else await api.post(path, editing);
      toast.success("Workflow saved.");
      setEditing(null);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the workflow.");
    } finally { setBusy(false); }
  }

  async function act(path: string, body?: unknown, message?: string) {
    try {
      await api.post(path, body ?? {});
      if (message) toast.success(message);
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed.");
    }
  }

  function updateStep(i: number, patch: Partial<Step>) {
    setEditing((d) => d ? { ...d, steps: d.steps.map((s, n) => (n === i ? { ...s, ...patch } : s)) } : d);
  }

  function moveStep(i: number, dir: -1 | 1) {
    setEditing((d) => {
      if (!d) return d;
      const steps = [...d.steps];
      const to = i + dir;
      if (to < 0 || to >= steps.length) return d;
      [steps[i], steps[to]] = [steps[to], steps[i]];
      return { ...d, steps };
    });
  }

  return (
    <div className="space-y-6">
      <Section
        title="Automation builder"
        description="Custom triggers, conditions, delayed steps and schedules — dry-run before you turn anything on."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="h-11 gap-1.5 lg:h-8" onClick={() => void act("/workflows/tick", {}, "Due automations checked.")}>
              <Clock className="h-3.5 w-3.5" aria-hidden /> Run due automations
            </Button>
            <Button size="sm" className="h-11 gap-1.5 lg:h-8" onClick={() => setEditing(blank())}>
              <Plus className="h-3.5 w-3.5" aria-hidden /> New workflow
            </Button>
          </div>
        }
      >
        <Card>
          <CardContent className="px-4 py-4">
            {defs.length === 0 ? (
              <EmptyState icon={Workflow} title="No custom workflows" description="Build one with a trigger and a few steps — you can dry-run it in private." />
            ) : (
              <ul className="space-y-3">
                {defs.map((d) => (
                  <li key={d.id} className="rounded-xl border border-border p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="font-display text-[15px] font-semibold text-ink">{d.name}</span>
                          <Badge variant="outline" className="border-transparent bg-surface-sunken text-[10px] text-ink-muted">v{d.version}</Badge>
                          <Badge variant="outline" className="border-transparent bg-info-bg text-[10px] text-info">{TRIGGER_LABELS[d.triggerType] ?? d.triggerType}</Badge>
                          <Badge variant="outline" className="border-transparent bg-violet-bg text-[10px] text-violet">{d.schedule}</Badge>
                        </p>
                        <p className="mt-1 text-xs text-ink-muted">
                          {d.steps.length} step(s) · {d.stats.fired} fired · {d.stats.suppressed} suppressed
                          {d.lastRunAt ? ` · last run ${new Date(d.lastRunAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-ink-muted">Active</span>
                        <Switch
                          checked={d.isActive}
                          aria-label={`${d.isActive ? "Deactivate" : "Activate"} ${d.name}`}
                          onCheckedChange={(v) => void act(`/workflows/defs/${d.id}/toggle`, { isActive: v }, v ? "Workflow activated." : "Workflow paused.")}
                        />
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => setEditing(d)}>Edit</Button>
                      <Button variant="outline" size="sm" onClick={() => void (async () => {
                        try { setPreview(await api.post<Preview>(`/workflows/defs/${d.id}/preview`, {})); }
                        catch (e) { toast.error(e instanceof Error ? e.message : "Preview failed."); }
                      })()}>Dry run</Button>
                      <Button variant="outline" size="sm" onClick={() => void act(`/workflows/defs/${d.id}/run`, {}, "Workflow run complete.")}>
                        <Play className="h-3.5 w-3.5" aria-hidden /> Run now
                      </Button>
                      {d.versions.length ? (
                        <Select onValueChange={(v) => void act(`/workflows/defs/${d.id}/rollback`, { version: Number(v) }, "Version restored.")}>
                          <SelectTrigger className="h-8 w-32 text-xs" aria-label="Restore a previous version"><SelectValue placeholder="Restore v…" /></SelectTrigger>
                          <SelectContent>
                            {d.versions.map((v) => <SelectItem key={v.version} value={String(v.version)}>v{v.version}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : null}
                      <Button
                        variant="ghost" size="sm" className="ml-auto text-danger"
                        aria-label={`Delete ${d.name}`}
                        onClick={() => void (async () => {
                          try { await api.del(`/workflows/defs/${d.id}`); toast.success("Workflow deleted."); refresh(); }
                          catch (e) { toast.error(e instanceof Error ? e.message : "Delete failed."); }
                        })()}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete
                      </Button>
                    </div>
                    <ol className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-ink-secondary">
                      {d.steps.map((s, i) => (
                        <li key={i} className="flex items-center gap-2">
                          <span className="grid h-5 w-5 place-items-center rounded-full bg-surface-sunken text-[10px] font-semibold text-ink-muted">{i + 1}</span>
                          <span>{STEP_LABELS[s.type]}</span>
                          {s.delayMins ? <span className="text-ink-muted">· after {s.delayMins} min</span> : null}
                          {s.onlyIfStage ? <span className="text-ink-muted">· only if {STAGE_LABELS[s.onlyIfStage] ?? s.onlyIfStage}</span> : null}
                        </li>
                      ))}
                    </ol>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {runs.length ? (
          <Card>
            <CardContent className="px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Recent custom runs</p>
              <ul className="mt-2 divide-y">
                {runs.slice(0, 10).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-xs">
                    <span className="font-medium text-ink">{r.workflowName}</span>
                    <span className="text-ink-muted">{r.subjectName || "—"}</span>
                    <Badge variant="outline" className={cn("border-transparent text-[10px]", r.status === "fired" ? "bg-success-bg text-success" : r.status === "suppressed" ? "bg-warning-bg text-warning" : "bg-surface-sunken text-ink-muted")}>{r.status}</Badge>
                    <span className="text-ink-muted">{r.detail}</span>
                    <span className="ml-auto text-ink-muted">{new Date(r.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}
      </Section>

      <Dialog open={!!editing} onOpenChange={(v) => { if (!v) setEditing(null); }}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing?.id ? `Edit ${editing.name}` : "New workflow"}</DialogTitle>
            <DialogDescription>Every value is validated and whitelisted on the server. Delayed steps are queued for a later tick.</DialogDescription>
          </DialogHeader>
          {editing ? (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="wf-name">Name</Label>
                  <Input id="wf-name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Welcome first-time guests" />
                </div>
                <div className="space-y-1.5">
                  <Label>When this happens</Label>
                  <Select value={editing.triggerType} onValueChange={(v) => setEditing({ ...editing, triggerType: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Object.entries(TRIGGER_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                {editing.triggerType === "stage_is" ? (
                  <div className="space-y-1.5">
                    <Label>Stage</Label>
                    <Select value={editing.triggerConfig.stage ?? ""} onValueChange={(v) => setEditing({ ...editing, triggerConfig: { ...editing.triggerConfig, stage: v } })}>
                      <SelectTrigger><SelectValue placeholder="Choose stage" /></SelectTrigger>
                      <SelectContent>
                        {LIFECYCLE_STAGES.map((s) => <SelectItem key={s} value={s}>{STAGE_LABELS[s] ?? s}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
                {editing.triggerType === "birthday_soon" ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="wf-days">Within days</Label>
                    <Input id="wf-days" type="number" min={1} max={365} value={editing.triggerConfig.days ?? 30} onChange={(e) => setEditing({ ...editing, triggerConfig: { ...editing.triggerConfig, days: Number(e.target.value) } })} />
                  </div>
                ) : null}
                {editing.triggerType === "absent_weeks" ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="wf-weeks">Weeks absent</Label>
                    <Input id="wf-weeks" type="number" min={1} max={52} value={editing.triggerConfig.weeks ?? 3} onChange={(e) => setEditing({ ...editing, triggerConfig: { ...editing.triggerConfig, weeks: Number(e.target.value) } })} />
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <Label>Only in stage</Label>
                  <Select value={editing.conditions.stage ?? ""} onValueChange={(v) => setEditing({ ...editing, conditions: { ...editing.conditions, stage: v || undefined } })}>
                    <SelectTrigger><SelectValue placeholder="Any stage" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="">Any stage</SelectItem>
                      {LIFECYCLE_STAGES.map((s) => <SelectItem key={s} value={s}>{STAGE_LABELS[s] ?? s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Schedule</Label>
                  <Select value={editing.schedule} onValueChange={(v) => setEditing({ ...editing, schedule: v as Def["schedule"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="manual">Manual only</SelectItem>
                      <SelectItem value="hourly">Every hour</SelectItem>
                      <SelectItem value="daily">Once a day</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2 border-t border-border pt-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Steps</p>
                  <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setEditing({ ...editing, steps: [...editing.steps, { type: "task", title: "Follow up" }] })}>
                    <Plus className="h-3.5 w-3.5" aria-hidden /> Add step
                  </Button>
                </div>
                {editing.steps.map((step, i) => (
                  <div key={i} className="space-y-2 rounded-xl border border-border bg-surface-sunken/40 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="grid h-6 w-6 place-items-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">{i + 1}</span>
                      <Select value={step.type} onValueChange={(v) => updateStep(i, { type: v as StepType })}>
                        <SelectTrigger className="h-8 w-48"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {(Object.keys(STEP_LABELS) as StepType[]).map((k) => <SelectItem key={k} value={k}>{STEP_LABELS[k]}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <div className="ml-auto flex gap-1">
                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => moveStep(i, -1)}><ArrowUp className="h-3.5 w-3.5" aria-hidden /></Button>
                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label={`Move step ${i + 1} down`} disabled={i === editing.steps.length - 1} onClick={() => moveStep(i, 1)}><ArrowDown className="h-3.5 w-3.5" aria-hidden /></Button>
                        <Button type="button" variant="ghost" size="icon" className="h-7 w-7 text-danger" aria-label={`Remove step ${i + 1}`} onClick={() => setEditing({ ...editing, steps: editing.steps.filter((_, n) => n !== i) })}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(step.type === "email" || step.type === "sms") ? (
                        <>
                          {step.type === "email" ? (
                            <Input value={step.subject ?? ""} placeholder="Subject" onChange={(e) => updateStep(i, { subject: e.target.value })} aria-label="Step subject" />
                          ) : null}
                          <Textarea rows={2} className="sm:col-span-2" value={step.body ?? ""} placeholder="Message — {{firstName}} and {{church}} are supported" onChange={(e) => updateStep(i, { body: e.target.value })} aria-label="Step message" />
                        </>
                      ) : null}
                      {step.type === "task" ? (
                        <Input value={step.title ?? ""} placeholder="Task title" onChange={(e) => updateStep(i, { title: e.target.value })} aria-label="Task title" />
                      ) : null}
                      {step.type === "tag" ? (
                        <Input value={step.tag ?? ""} placeholder="Tag name" onChange={(e) => updateStep(i, { tag: e.target.value })} aria-label="Tag name" />
                      ) : null}
                      <Input type="number" min={0} max={43200} value={step.delayMins ?? 0} onChange={(e) => updateStep(i, { delayMins: Number(e.target.value) })} aria-label={`Delay in minutes for step ${i + 1}`} placeholder="Delay (minutes)" />
                      <Select value={step.onlyIfStage ?? ""} onValueChange={(v) => updateStep(i, { onlyIfStage: v || undefined })}>
                        <SelectTrigger aria-label="Only if stage"><SelectValue placeholder="Only if stage: any" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="">Any stage</SelectItem>
                          {LIFECYCLE_STAGES.map((s) => <SelectItem key={s} value={s}>{STAGE_LABELS[s] ?? s}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button type="button" disabled={busy || !editing?.name.trim() || !editing.steps.length} onClick={() => void save()}>
              <Save className="h-4 w-4" aria-hidden /> {busy ? "Saving…" : "Save workflow"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!preview} onOpenChange={(v) => { if (!v) setPreview(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Dry run — {preview?.workflow.name}</DialogTitle>
            <DialogDescription>{preview?.note}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Matching people</p>
              <ul className="mt-1 divide-y">
                {preview?.people.map((p) => (
                  <li key={p.id} className="flex justify-between py-2 text-sm">
                    <span className="text-ink">{p.name}</span>
                    <span className={p.suppressed ? "text-warning" : "text-success"}>{p.suppressed ?? "would fire"}</span>
                  </li>
                ))}
                {!preview?.people.length ? <li className="py-2 text-sm text-ink-muted">No matches in the sample window.</li> : null}
              </ul>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Planned steps</p>
              <ol className="mt-1 space-y-1 text-sm text-ink-secondary">
                {preview?.steps.map((s, i) => (
                  <li key={i} className="flex flex-wrap gap-2">
                    <span className="font-medium text-ink">{i + 1}. {s.type}</span>
                    <span className="truncate">{s.detail}</span>
                    {s.delayMins ? <span className="text-ink-muted">after {s.delayMins} min</span> : null}
                    {s.onlyIfStage ? <span className="text-ink-muted">only if {s.onlyIfStage}</span> : null}
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
