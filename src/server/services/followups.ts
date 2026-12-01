import { db } from "@/server/db";
import { can, canAny, type SessionUser } from "@/server/permissions";
import { badRequest, forbidden } from "@/server/http";
import { audit } from "@/server/audit";

/**
 * Shepherd-style follow-up suggestions (backend only) — rule-based care
 * prompts that turn the People module's rich signals (stage, attendance,
 * birthdays, recency) into ASSIGNED FollowUpTask rows the pipeline module
 * already understands (same model, same "My tasks" surface, same completion
 * flow). This is NOT automation: a human reviews suggestions and chooses.
 *
 * Rules (staff-facing, people.edit gated):
 *   guest_not_contacted — guests & returning guests with no follow-up touch
 *   absent_4_weeks      — attender/member/leader not seen in 4+ weeks
 *   birthday_this_week  — birthdays in the next 7 days
 *   new_no_task         — added in the last 30 days with no open task
 *
 * Anyone with an OPEN (pending/overdue) follow-up task is excluded from ALL
 * rules — we never double-book a person who is already being followed up.
 */

const OPEN_TASK_STATUSES = ["pending", "overdue"];

export type FollowUpRuleKey =
  | "guest_not_contacted"
  | "absent_4_weeks"
  | "birthday_this_week"
  | "new_no_task";

export interface FollowUpSuggestion {
  personId: string;
  firstName: string;
  lastName: string;
  photoUrl: string | null;
  lifecycleStage: string;
  rule: FollowUpRuleKey;
  /** Short reason shown in the UI. */
  reason: string;
  /** Suggested task title. */
  suggestedTitle: string;
  /** Rule-specific context (days absent, birthday date…). */
  detail: string | null;
}

const RULE_TITLES: Record<FollowUpRuleKey, string> = {
  guest_not_contacted: "Reach out to new guest",
  absent_4_weeks: "Check in — not seen in a while",
  birthday_this_week: "Send birthday wishes",
  new_no_task: "Welcome & first contact",
};

function daysSince(date: Date, now = new Date()): number {
  return Math.floor((now.getTime() - date.getTime()) / 86400_000);
}

/** Day-of-year style (month, day) match across a forward window — birthdays
 *  repeat yearly, so we compare (month, day) pairs, not absolute dates. */
function birthdayWithinNextDays(birthdate: Date, days: number, now = new Date()): boolean {
  const bMonth = birthdate.getUTCMonth();
  const bDay = birthdate.getUTCDate();
  for (let i = 0; i <= days; i++) {
    const d = new Date(now.getTime() + i * 86400_000);
    if (d.getUTCMonth() === bMonth && d.getUTCDate() === bDay) return true;
  }
  return false;
}

export async function suggestFollowUps(user: SessionUser): Promise<{ items: FollowUpSuggestion[] }> {
  if (!can(user, "people.edit")) {
    throw forbidden('Follow-up suggestions require people editing rights (people.edit).');
  }

  const now = new Date();
  const alive = {
    orgId: user.orgId,
    deletedAt: null,
    status: "active" as const,
  };

  // People already being followed up are excluded from every rule.
  const openTasks = await db.followUpTask.findMany({
    where: { orgId: user.orgId, status: { in: OPEN_TASK_STATUSES } },
    select: { personId: true },
  });
  const busy = new Set(openTasks.map((t) => t.personId));

  const [guests, absentees, birthdays, newcomers] = await Promise.all([
    // R1 — guests created 3–60 days ago
    db.person.findMany({
      where: {
        ...alive,
        lifecycleStage: { in: ["guest", "returning_guest"] },
        createdAt: { gte: new Date(now.getTime() - 60 * 86400_000), lte: new Date(now.getTime() - 3 * 86400_000) },
      },
      select: { id: true, firstName: true, lastName: true, photoUrl: true, lifecycleStage: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: 40,
    }),
    // R2 — attender/member/leader not seen in 28+ days (never-seen uses createdAt)
    db.person.findMany({
      where: {
        ...alive,
        lifecycleStage: { in: ["attender", "member", "leader"] },
        OR: [
          { lastAttendedAt: { lte: new Date(now.getTime() - 28 * 86400_000) } },
          { lastAttendedAt: null, createdAt: { lte: new Date(now.getTime() - 28 * 86400_000) } },
        ],
      },
      select: { id: true, firstName: true, lastName: true, photoUrl: true, lifecycleStage: true, lastAttendedAt: true, createdAt: true },
      orderBy: { lastAttendedAt: "asc" },
      take: 40,
    }),
    // R3 — birthdays in the next 7 days. Prisma can't compare (month, day)
    // across years, so pull a generous window and filter in JS.
    db.person.findMany({
      where: { ...alive, birthdate: { not: null } },
      select: { id: true, firstName: true, lastName: true, photoUrl: true, lifecycleStage: true, birthdate: true },
      take: 2000,
    }),
    // R4 — added in the last 30 days
    db.person.findMany({
      where: { ...alive, createdAt: { gte: new Date(now.getTime() - 30 * 86400_000) } },
      select: { id: true, firstName: true, lastName: true, photoUrl: true, lifecycleStage: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 40,
    }),
  ]);

  const items: FollowUpSuggestion[] = [];
  const push = (rule: FollowUpRuleKey, p: { id: string; firstName: string; lastName: string; photoUrl: string | null; lifecycleStage: string }, reason: string, detail: string | null) => {
    if (busy.has(p.id) || items.some((i) => i.personId === p.id)) return;
    items.push({
      personId: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      photoUrl: p.photoUrl,
      lifecycleStage: p.lifecycleStage,
      rule,
      reason,
      suggestedTitle: RULE_TITLES[rule],
      detail,
    });
  };

  for (const p of guests) {
    const age = daysSince(new Date(p.createdAt), now);
    push("guest_not_contacted", p, `Guest (${p.lifecycleStage === "guest" ? "first visit" : "returning"}) added ${age} days ago — no open follow-up`, `${age} days since added`);
  }
  for (const p of absentees) {
    const ref = p.lastAttendedAt ? new Date(p.lastAttendedAt) : new Date(p.createdAt);
    const days = daysSince(ref, now);
    push("absent_4_weeks", p, `Not seen in ${days} days (last attendance ${p.lastAttendedAt ? "recorded" : "never"})`, `${days} days since last seen`);
  }
  for (const p of birthdays) {
    if (!p.birthdate) continue;
    const bd = new Date(p.birthdate);
    if (!birthdayWithinNextDays(bd, 7, now)) continue;
    const soon = new Date(now.getTime() + 86400_000 * 7);
    push("birthday_this_week", p, "Birthday within the next 7 days", `Birthday ${bd.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}${soon ? "" : ""}`);
    if (items.filter((i) => i.rule === "birthday_this_week").length >= 25) break;
  }
  for (const p of newcomers) {
    const age = daysSince(new Date(p.createdAt), now);
    push("new_no_task", p, `New in the church directory (${age} days ago) — no follow-up yet`, `Added ${age} days ago`);
  }

  return { items: items.slice(0, 60) };
}

export interface CreateFollowUpInput {
  personId: string;
  title?: string;
  rule?: FollowUpRuleKey;
  dueInDays?: number;
}

/**
 * Turn selected suggestions into REAL FollowUpTask rows (assigned to the
 * current user by default — shepherds own their follow-ups). Duplicate-safe:
 * a person with an open task of the same title is skipped, not re-created.
 */
export async function createFollowUpTasks(
  user: SessionUser,
  inputs: CreateFollowUpInput[],
  meta: { ip?: string; userAgent?: string },
) {
  if (!canAny(user, ["people.edit", "pipeline.view"])) {
    throw forbidden('Creating follow-up tasks requires people editing or pipeline access.');
  }
  if (!Array.isArray(inputs) || inputs.length === 0) throw badRequest("At least one follow-up task is required.");
  if (inputs.length > 100) throw badRequest("Create up to 100 follow-up tasks at a time.");

  const personIds = [...new Set(inputs.map((i) => i.personId).filter((v) => typeof v === "string"))];
  if (!personIds.length) throw badRequest("personId is required for every task.");

  const people = await db.person.findMany({
    where: { id: { in: personIds }, orgId: user.orgId, deletedAt: null, status: "active" },
    select: { id: true, firstName: true, lastName: true },
  });
  const known = new Set(people.map((p) => p.id));
  const nameOf = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`] as const));

  const openTasks = await db.followUpTask.findMany({
    where: { orgId: user.orgId, personId: { in: personIds }, status: { in: OPEN_TASK_STATUSES } },
    select: { personId: true, title: true },
  });
  const openKey = new Set(openTasks.map((t) => `${t.personId}::${t.title ?? ""}`));

  const created: { id: string; personId: string; name: string; title: string }[] = [];
  const skipped: { personId: string; name: string; reason: string }[] = [];
  const now = Date.now();

  for (const input of inputs) {
    if (!known.has(input.personId)) {
      skipped.push({ personId: input.personId, name: "Unknown", reason: "Person not found in your church." });
      continue;
    }
    const title = (input.title?.trim() || RULE_TITLES[input.rule ?? "new_no_task"] || "Follow up").slice(0, 120);
    if (openKey.has(`${input.personId}::${title}`)) {
      skipped.push({ personId: input.personId, name: nameOf.get(input.personId) ?? "Unknown", reason: `Already has an open "${title}" task.` });
      continue;
    }
    const dueInDays = Number.isFinite(input.dueInDays) ? Math.min(90, Math.max(1, Math.floor(input.dueInDays ?? 3))) : 3;
    const row = await db.followUpTask.create({
      data: {
        orgId: user.orgId,
        personId: input.personId,
        title,
        assignedToMembershipId: user.membershipId,
        assignedToName: user.name,
        dueDate: new Date(now + dueInDays * 86400_000),
        status: "pending",
      },
    });
    openKey.add(`${input.personId}::${title}`);
    created.push({ id: row.id, personId: input.personId, name: nameOf.get(input.personId) ?? "Unknown", title });
  }

  await audit({
    orgId: user.orgId, actor: user, action: "followup.tasks.create", entityType: "follow_up_task",
    after: { created: created.length, skipped: skipped.length, rules: [...new Set(inputs.map((i) => i.rule).filter(Boolean))] },
    ip: meta.ip, userAgent: meta.userAgent,
  });

  return { created, skipped };
}
