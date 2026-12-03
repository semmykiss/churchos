import { randomUUID } from "crypto";
import { db } from "@/server/db";
import { audit, j } from "@/server/audit";
import { badRequest, notFound } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import { deliverEmail, deliverSms } from "@/server/services/integrations";
import { userIdsWithPermission } from "@/server/services/notifications";

/**
 * Workflow builder (additive to the five fixed templates) — definitions,
 * versions, schedules, delayed actions and run logs live in org-scoped
 * ServerSetting rows, so no schema migration is required. The engine reuses
 * the app's real delivery/consent paths and never writes for a suppressed
 * (deceased / do-not-contact) person.
 */

const DEF_CAP = 30;
const RUN_CAP = 200;
const PENDING_CAP = 500;
const DEDUPE_CAP = 2000;

export const TRIGGERS = ["person_created", "stage_is", "birthday_soon", "absent_weeks"] as const;
export type Trigger = (typeof TRIGGERS)[number];
export const STEP_TYPES = ["email", "sms", "task", "tag", "notify"] as const;
export type StepType = (typeof STEP_TYPES)[number];

export interface WorkflowStep {
  type: StepType;
  subject?: string;
  body?: string;
  title?: string;
  tag?: string;
  delayMins?: number;
  onlyIfStage?: string;
}

export interface WorkflowDef {
  id: string;
  name: string;
  triggerType: Trigger;
  triggerConfig: { stage?: string; days?: number; weeks?: number };
  conditions: { stage?: string; groupId?: string };
  steps: WorkflowStep[];
  schedule: "manual" | "hourly" | "daily";
  isActive: boolean;
  version: number;
  versions: WorkflowDef[];
  lastRunAt: string | null;
  createdAt: string;
}

interface RunLog {
  id: string;
  workflowId: string;
  workflowName: string;
  subjectId: string;
  subjectName: string;
  status: "fired" | "suppressed" | "failed" | "no_match";
  detail: string;
  at: string;
}

interface PendingAction {
  id: string;
  workflowId: string;
  personId: string;
  step: WorkflowStep;
  dueAt: string;
}

const keyFor = (orgId: string, name: "defs" | "runs" | "pending" | "dedupe") => `workflow:${name}:${orgId}`;

async function read<T>(orgId: string, name: "defs" | "runs" | "pending" | "dedupe"): Promise<T> {
  const row = await db.serverSetting.findUnique({ where: { key: keyFor(orgId, name) } });
  const fallback = name === "dedupe" ? {} : [];
  return j<T>(row?.value, fallback as T);
}
async function write<T>(orgId: string, name: "defs" | "runs" | "pending" | "dedupe", value: T): Promise<void> {
  await db.serverSetting.upsert({
    where: { key: keyFor(orgId, name) },
    create: { key: keyFor(orgId, name), value: JSON.stringify(value) },
    update: { value: JSON.stringify(value) },
  });
}

function cleanSteps(raw: unknown): WorkflowStep[] {
  if (!Array.isArray(raw)) throw badRequest("steps must be a list.");
  const out: WorkflowStep[] = [];
  for (const s of raw.slice(0, 12)) {
    if (!s || typeof s !== "object" || !(STEP_TYPES as readonly string[]).includes(String((s as any).type))) continue;
    const src = s as Record<string, unknown>;
    const delay = Number(src.delayMins);
    const step: WorkflowStep = {
      type: String(src.type) as StepType,
      subject: String(src.subject ?? "").slice(0, 180) || undefined,
      body: String(src.body ?? "").slice(0, 4000) || undefined,
      title: String(src.title ?? "").slice(0, 180) || undefined,
      tag: String(src.tag ?? "").slice(0, 60) || undefined,
      delayMins: Number.isFinite(delay) && delay >= 0 ? Math.min(60 * 24 * 30, Math.round(delay)) : undefined,
      onlyIfStage: typeof src.onlyIfStage === "string" && src.onlyIfStage ? src.onlyIfStage : undefined,
    };
    if (step.type === "email" || step.type === "sms") {
      if (!step.body && !step.subject) throw badRequest(`Every ${step.type} step needs a message.`);
    }
    if (step.type === "tag" && !step.tag) throw badRequest("Tag steps need a tag name.");
    out.push(step);
  }
  if (!out.length) throw badRequest("Add at least one valid step.");
  return out;
}

function cleanDef(raw: any, existing?: WorkflowDef): WorkflowDef {
  const name = String(raw?.name ?? "").trim().slice(0, 100);
  if (!name) throw badRequest("Give the workflow a name.");
  const triggerType = String(raw?.triggerType ?? "") as Trigger;
  if (!(TRIGGERS as readonly string[]).includes(triggerType)) throw badRequest("Choose a valid trigger.");
  const cfg = raw?.triggerConfig ?? {};
  const triggerConfig = {
    stage: typeof cfg.stage === "string" ? cfg.stage : undefined,
    days: Math.min(365, Math.max(1, Math.round(Number(cfg.days) || 30))),
    weeks: Math.min(52, Math.max(1, Math.round(Number(cfg.weeks) || 3))),
  };
  if (triggerType === "stage_is" && !triggerConfig.stage) throw badRequest("Stage workflows need a stage to watch.");
  const conditions = {
    stage: typeof raw?.conditions?.stage === "string" && raw.conditions.stage ? raw.conditions.stage : undefined,
    groupId: typeof raw?.conditions?.groupId === "string" && raw.conditions.groupId ? raw.conditions.groupId : undefined,
  };
  const schedule = ["manual", "hourly", "daily"].includes(String(raw?.schedule)) ? String(raw.schedule) as WorkflowDef["schedule"] : "manual";
  return {
    id: existing?.id ?? `wf_${randomUUID()}`,
    name,
    triggerType,
    triggerConfig,
    conditions,
    steps: cleanSteps(raw?.steps),
    schedule,
    isActive: existing?.isActive ?? false,
    version: (existing?.version ?? 0) + 1,
    versions: existing ? [...(existing.versions ?? []), existing].slice(-8) : [],
    lastRunAt: existing?.lastRunAt ?? null,
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };
}

export async function listDefinitions(user: SessionUser) {
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  const runs = await read<RunLog[]>(user.orgId, "runs");
  return {
    items: defs.map((d) => ({
      ...d,
      stats: {
        fired: runs.filter((r) => r.workflowId === d.id && r.status === "fired").length,
        suppressed: runs.filter((r) => r.workflowId === d.id && r.status === "suppressed").length,
        lastRunAt: runs.find((r) => r.workflowId === d.id)?.at ?? null,
      },
    })),
    runs: runs.slice(0, 50),
  };
}

async function requireManage(user: SessionUser) {
  if (!can(user, "workflows.manage")) throw badRequest("Managing workflows requires workflows.manage.");
}

export async function saveDefinition(user: SessionUser, input: any) {
  await requireManage(user);
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  const existing = input?.id ? defs.find((d) => d.id === input.id) : undefined;
  if (input?.id && !existing) throw notFound("Workflow not found.");
  const next = cleanDef(input, existing);
  const updated = existing ? defs.map((d) => (d.id === next.id ? next : d)) : [next, ...defs];
  await write(user.orgId, "defs", updated.slice(0, DEF_CAP));
  await audit({
    orgId: user.orgId, actor: user, action: existing ? "workflow.builder.update" : "workflow.builder.create",
    entityType: "workflow_definition", entityId: next.id,
    after: { name: next.name, trigger: next.triggerType, steps: next.steps.length, version: next.version },
  });
  return next;
}

export async function deleteDefinition(user: SessionUser, id: string) {
  await requireManage(user);
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  if (!defs.some((d) => d.id === id)) throw notFound("Workflow not found.");
  await write(user.orgId, "defs", defs.filter((d) => d.id !== id));
  await audit({ orgId: user.orgId, actor: user, action: "workflow.builder.delete", entityType: "workflow_definition", entityId: id });
  return { ok: true };
}

export async function toggleDefinition(user: SessionUser, id: string, isActive: boolean) {
  await requireManage(user);
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  const def = defs.find((d) => d.id === id);
  if (!def) throw notFound("Workflow not found.");
  def.isActive = !!isActive;
  await write(user.orgId, "defs", defs);
  await audit({
    orgId: user.orgId, actor: user, action: "workflow.builder.toggle",
    entityType: "workflow_definition", entityId: id, after: { isActive: def.isActive },
  });
  return def;
}

export async function rollbackDefinition(user: SessionUser, id: string, version: number) {
  await requireManage(user);
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  const def = defs.find((d) => d.id === id);
  if (!def) throw notFound("Workflow not found.");
  const old = (def.versions ?? []).find((v) => v.version === version);
  if (!old) throw notFound("That version is no longer available.");
  const restored: WorkflowDef = { ...old, version: def.version + 1, lastRunAt: def.lastRunAt, versions: [...(def.versions ?? []), def].slice(-8) };
  await write(user.orgId, "defs", defs.map((d) => (d.id === id ? restored : d)));
  await audit({
    orgId: user.orgId, actor: user, action: "workflow.builder.rollback",
    entityType: "workflow_definition", entityId: id, after: { from: def.version, restored: old.version },
  });
  return restored;
}

// ── matching & execution ─────────────────────────────────────────────────────

function suppressionReason(person: { status: string; custom: string | null }): string | null {
  if (person.status === "deceased") return "suppressed:deceased";
  if (j<{ do_not_contact?: boolean }>(person.custom, {}).do_not_contact) return "suppressed:do_not_contact";
  return null;
}

async function matchingPeople(orgId: string, def: WorkflowDef, since: Date): Promise<any[]> {
  const where: any = { orgId, deletedAt: null, status: "active" };
  if (def.conditions.stage) where.lifecycleStage = def.conditions.stage;
  if (def.triggerType === "stage_is") where.lifecycleStage = def.triggerConfig.stage;
  if (def.triggerType === "person_created") where.createdAt = { gte: since };
  if (def.triggerType === "birthday_soon") {
    // SQLite-safe: load active people with a birthdate and filter day/month in JS.
    where.birthdate = { not: null };
  }
  const people = await db.person.findMany({ where, take: 1000 });
  const now = new Date();

  return people.filter((p) => {
    if (def.conditions.groupId) return true; // filtered below with one query per run
    if (def.triggerType === "birthday_soon") {
      const b = p.birthdate;
      if (!b) return false;
      const next = new Date(now.getFullYear(), b.getMonth(), b.getDate());
      if (next < now) next.setFullYear(next.getFullYear() + 1);
      const days = Math.ceil((next.getTime() - now.getTime()) / (24 * 3600_000));
      return days <= (def.triggerConfig.days ?? 30);
    }
    if (def.triggerType === "absent_weeks") return true // attendance checked in bulk below
    return true;
  });
}

async function applyConditions(orgId: string, def: WorkflowDef, people: any[]): Promise<any[]> {
  if (!def.conditions.groupId || !people.length) return people;
  const members = await db.groupMember.findMany({
    where: { orgId, groupId: def.conditions.groupId, personId: { in: people.map((p) => p.id) }, status: "active" },
    select: { personId: true },
  });
  const ids = new Set(members.map((m) => m.personId));
  return people.filter((p) => ids.has(p.id));
}

async function absentPeople(orgId: string, def: WorkflowDef, people: any[]): Promise<any[]> {
  if (def.triggerType !== "absent_weeks" || !people.length) return people;
  const cutoff = new Date(Date.now() - (def.triggerConfig.weeks ?? 3) * 7 * 24 * 3600_000);
  const attended = await db.attendanceRecord.findMany({
    where: { orgId, personId: { in: people.map((p) => p.id) }, checkedInAt: { gte: cutoff } },
    select: { personId: true },
  });
  const present = new Set(attended.map((a) => a.personId));
  return people.filter((p) => !present.has(p.id));
}

async function executeStep(orgId: string, personId: string, step: WorkflowStep, label: string): Promise<string> {
  const person = await db.person.findFirst({ where: { id: personId, orgId }, select: { firstName: true, lastName: true, email: true, phone: true, lifecycleStage: true } });
  if (!person) return "failed: person_not_found";
  const name = `${person.firstName} ${person.lastName}`;
  if (step.onlyIfStage && person.lifecycleStage !== step.onlyIfStage) return `skipped: not ${step.onlyIfStage}`;

  switch (step.type) {
    case "email": {
      if (!person.email) return "skipped: no email";
      const prefs = await db.communicationPreference.findFirst({ where: { orgId, personId, channel: "email", optedIn: true } });
      if (!prefs) return "suppressed: no email consent";
      const body = (step.body ?? "").replaceAll("{{firstName}}", person.firstName).replaceAll("{{church}}", label);
      const res = await deliverEmail(orgId, person.email, step.subject ?? "A note from your church", body);
      return res.ok ? "sent: email" : `failed: ${res.error}`;
    }
    case "sms": {
      if (!person.phone) return "skipped: no phone";
      const prefs = await db.communicationPreference.findFirst({ where: { orgId, personId, channel: "sms", optedIn: true } });
      if (!prefs) return "suppressed: no SMS consent";
      const body = (step.body ?? "").replaceAll("{{firstName}}", person.firstName).replaceAll("{{church}}", label);
      const res = await deliverSms(orgId, person.phone, body);
      return res.ok ? "sent: sms" : `failed: ${res.error}`;
    }
    case "task": {
      await db.followUpTask.create({
        data: {
          orgId, personId, title: step.title ?? "Follow up",
          dueDate: new Date(Date.now() + 24 * 3600_000), status: "pending",
        },
      });
      return "created: follow-up task";
    }
    case "tag": {
      const tag = await db.tag.upsert({
        where: { orgId_name: { orgId, name: step.tag! } },
        create: { orgId, name: step.tag! },
        update: {},
      });
      await db.personTag.upsert({
        where: { personId_tagId: { personId, tagId: tag.id } },
        create: { personId, tagId: tag.id },
        update: {},
      });
      return `added: tag ${step.tag}`;
    }
    case "notify": {
      const users = await userIdsWithPermission(orgId, "workflows.manage");
      if (!users.length) return "skipped: no staff to notify";
      await db.notification.createMany({
        data: users.map((userId) => ({
          orgId, userId, module: "workflows", type: "workflow.fired",
          title: name, body: "An automation flagged this person for follow-up.",
          entityType: "person", entityId: personId, linkModule: "people",
        })),
      });
      return `notified: ${users.length} staff`;
    }
  }
}

export async function previewDefinition(user: SessionUser, id: string, personId?: string) {
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  const def = defs.find((d) => d.id === id);
  if (!def) throw notFound("Workflow not found.");
  const people = personId
    ? await db.person.findMany({ where: { orgId: user.orgId, id: personId }, take: 1 })
    : (await applyConditions(user.orgId, def, await matchingPeople(user.orgId, def, new Date(Date.now() - 24 * 3600_000)))).slice(0, 3);
  return {
    workflow: { id: def.id, name: def.name, trigger: def.triggerType },
    people: people.map((p) => ({
      id: p.id,
      name: `${p.firstName} ${p.lastName}`,
      suppressed: suppressionReason(p),
    })),
    steps: def.steps.map((s) => ({
      type: s.type,
      delayMins: s.delayMins ?? 0,
      detail: s.subject || s.title || s.tag || s.body?.slice(0, 80) || s.type,
      onlyIfStage: s.onlyIfStage ?? null,
    })),
    note: "Preview only — nothing is sent or written.",
  };
}

async function runDefinition(orgId: string, def: WorkflowDef, orgName: string) {
  const runs = await read<RunLog[]>(orgId, "runs");
  const dedupe = await read<Record<string, string>>(orgId, "dedupe");
  const pending = await read<PendingAction[]>(orgId, "pending");
  const since = def.lastRunAt ? new Date(def.lastRunAt) : new Date(Date.now() - 24 * 3600_000);
  const today = new Date().toISOString().slice(0, 10);

  let matched = await applyConditions(orgId, def, await matchingPeople(orgId, def, since));
  if (def.triggerType === "absent_weeks") matched = await absentPeople(orgId, def, matched);

  const log: RunLog[] = [];
  for (const person of matched.slice(0, 100)) {
    const key = `${def.id}:${person.id}:${def.triggerType === "person_created" ? "once" : today}`;
    if (dedupe[key]) continue;
    dedupe[key] = new Date().toISOString();
    const reason = suppressionReason(person);
    if (reason) {
      log.push({ id: randomUUID(), workflowId: def.id, workflowName: def.name, subjectId: person.id, subjectName: `${person.firstName} ${person.lastName}`, status: "suppressed", detail: reason, at: new Date().toISOString() });
      continue;
    }
    for (const step of def.steps) {
      if (step.delayMins && step.delayMins > 0) {
        pending.push({
          id: randomUUID(), workflowId: def.id, personId: person.id, step,
          dueAt: new Date(Date.now() + step.delayMins * 60_000).toISOString(),
        });
      } else {
        let detail = "skipped";
        try { detail = await executeStep(orgId, person.id, step, orgName); }
        catch (e) { detail = `failed: ${e instanceof Error ? e.message.slice(0, 120) : "error"}`; }
        log.push({ id: randomUUID(), workflowId: def.id, workflowName: def.name, subjectId: person.id, subjectName: `${person.firstName} ${person.lastName}`, status: detail.startsWith("failed") ? "failed" : "fired", detail, at: new Date().toISOString() });
      }
    }
  }
  if (!matched.length) {
    log.push({ id: randomUUID(), workflowId: def.id, workflowName: def.name, subjectId: "", subjectName: "", status: "no_match", detail: "No people matched this trigger.", at: new Date().toISOString() });
  }
  def.lastRunAt = new Date().toISOString();
  const defs = await read<WorkflowDef[]>(orgId, "defs");
  await write(orgId, "defs", defs.map((d) => (d.id === def.id ? def : d)));
  await write(orgId, "runs", [...log, ...runs].slice(0, RUN_CAP));
  await write(orgId, "pending", pending.slice(-PENDING_CAP));
  await write(orgId, "dedupe", Object.fromEntries(Object.entries(dedupe).slice(-DEDUPE_CAP)));
  await audit({
    orgId, actorType: "system", actorLabel: "workflow-builder",
    action: "workflow.builder.run", entityType: "workflow_definition", entityId: def.id,
    after: { matched: matched.length, steps: log.length },
  });
  return { workflowId: def.id, matched: matched.length, actions: log.length };
}

async function processPending(orgId: string, orgName: string) {
  const pending = await read<PendingAction[]>(orgId, "pending");
  if (!pending.length) return 0;
  const now = Date.now();
  const due = pending.filter((p) => new Date(p.dueAt).getTime() <= now);
  if (!due.length) return 0;
  const runs = await read<RunLog[]>(orgId, "runs");
  const defs = await read<WorkflowDef[]>(orgId, "defs");
  const log: RunLog[] = [];
  for (const action of due) {
    const def = defs.find((d) => d.id === action.workflowId);
    let detail = "skipped";
    try { detail = await executeStep(orgId, action.personId, action.step, orgName); }
    catch (e) { detail = `failed: ${e instanceof Error ? e.message.slice(0, 120) : "error"}`; }
    const person = await db.person.findFirst({ where: { id: action.personId, orgId }, select: { firstName: true, lastName: true } });
    log.push({
      id: randomUUID(), workflowId: action.workflowId, workflowName: def?.name ?? "Deleted workflow",
      subjectId: action.personId, subjectName: person ? `${person.firstName} ${person.lastName}` : "",
      status: detail.startsWith("failed") ? "failed" : "fired", detail, at: new Date().toISOString(),
    });
  }
  const doneIds = new Set(due.map((a) => a.id));
  await write(orgId, "pending", pending.filter((p) => !doneIds.has(p.id)));
  await write(orgId, "runs", [...log, ...runs].slice(0, RUN_CAP));
  return due.length;
}

/** Run due definitions for ONE org plus its delayed steps. Used by the manual
 *  tick (tenant-scoped) and by the global cron loop. */
export async function runOrgTick(orgId: string): Promise<{ workflows: number; delayed: number }> {
  const row = await db.serverSetting.findUnique({ where: { key: keyFor(orgId, "defs") } });
  const defs = j<WorkflowDef[]>(row?.value, []);
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { name: true, status: true } });
  if (!org || org.status !== "active") return { workflows: 0, delayed: 0 };
  const delayed = await processPending(orgId, org.name);
  let workflows = 0;
  for (const def of defs.filter((d) => d.isActive && d.schedule !== "manual")) {
    const last = def.lastRunAt ? new Date(def.lastRunAt).getTime() : 0;
    const interval = def.schedule === "hourly" ? 3600_000 : 24 * 3600_000;
    if (Date.now() - last < interval) continue;
    await runDefinition(orgId, def, org.name);
    workflows++;
  }
  return { workflows, delayed };
}

/** Global cron loop across every org that has a definition. Idempotent:
 *  dedupe keys, lastRunAt and the pending queue all guard repeat calls. */
export async function runDueWorkflows(): Promise<{ orgs: number; workflows: number; delayed: number }> {
  const settingRows = await db.serverSetting.findMany({ where: { key: { startsWith: "workflow:defs:" } } });
  let workflows = 0;
  let delayed = 0;
  for (const row of settingRows) {
    const orgId = row.key.slice("workflow:defs:".length);
    const result = await runOrgTick(orgId);
    workflows += result.workflows;
    delayed += result.delayed;
  }
  return { orgs: settingRows.length, workflows, delayed };
}

export async function runNow(user: SessionUser, id: string) {
  await requireManage(user);
  const defs = await read<WorkflowDef[]>(user.orgId, "defs");
  const def = defs.find((d) => d.id === id);
  if (!def) throw notFound("Workflow not found.");
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { name: true } });
  const out = await runDefinition(user.orgId, def, org?.name ?? user.orgName);
  await processPending(user.orgId, org?.name ?? user.orgName);
  return out;
}
