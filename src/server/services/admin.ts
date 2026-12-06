import { createHash, randomBytes } from "crypto";
import { db } from "@/server/db";
import { audit, j, verifyAuditChain } from "@/server/audit";
import { deliverEmail, emailActive } from "@/server/services/integrations";
import { badRequest, notFound, forbidden } from "@/server/http";
import { PERMISSIONS, LADDER_PERMISSIONS, effectivePermissionsForRoles, can, type SessionUser } from "@/server/permissions";
import { resolveOrgLogoUrl } from "@/server/services/documents";
import { storage } from "@/server/services/documents/storage";

/**
 * Admin service (backend only — no HTTP, no React).
 * Business rules honored:
 *  • permission matrix answers "who can see giving?" straight from the DB roles
 *  • audit log is append-only and read-only here
 *  • settings PUT is owner-only and audited
 *  • CSV import: stage → per-row validation + duplicate preview → commit
 *    (creates guests tagged with the batch) → rollback within 7 days (soft delete)
 */

// ── permission matrix ────────────────────────────────────────────────────────

const MODULE_LABELS: Record<string, string> = {
  people: "people", groups: "groups", checkin: "check-in", events: "events",
  giving: "giving", batches: "batches", statements: "statements", comms: "communications",
  consent: "consent", schedule: "scheduling", care: "care", workflows: "workflows",
  reports: "reports", admin: "admin", audit: "audit log", portal: "member portal",
};

/** Human-readable overrides for permissions whose auto label reads poorly. */
const LABEL_OVERRIDES: Record<string, string> = {
  "admin.view": "View administration",
  "admin.manage": "Manage roles & access",
  "audit.view": "View audit log",
  "portal.use": "Use member portal",
  "people.edit.own_household": "Edit own household & dependents (scoped self-service)",
  "people.tags.manage": "Manage people tags",
  "people.groups.manage": "Manage group rosters",
};

export function permissionCatalogue() {
  const actions: Record<string, string> = {
    view: "View", create: "Create", edit: "Edit", manage: "Manage", archive: "Archive", merge: "Merge",
    send: "Send", assign: "Assign", respond: "Respond", kiosk: "Run kiosk", attendance: "Record attendance", use: "Use",
  };
  return PERMISSIONS.map((key) => {
    const [module, action = "view"] = key.split(".");
    return {
      key,
      module,
      label: LABEL_OVERRIDES[key] ?? `${actions[action] ?? "Access"} ${MODULE_LABELS[module] ?? module}`,
      // Ladder keys cannot be toggled independently — their module level owns them.
      managedByMatrix: LADDER_PERMISSIONS.has(key),
    };
  });
}

export async function permissionMatrix(user: SessionUser) {
  const roles = await db.role.findMany({
    where: { orgId: user.orgId },
    include: { permissions: true },
    orderBy: [{ isSystem: "desc" }, { name: "asc" }],
  });
  const matrix: Record<string, string[]> = {};
  for (const r of roles) matrix[r.key] = effectivePermissionsForRoles([r]);
  return {
    roles: roles.map((r) => ({ key: r.key, name: r.name, permissions: matrix[r.key] })),
    permissions: permissionCatalogue(),
    matrix,
    // "who can see giving?" — computed from effective grants, not hardcoded
    whoSeesGiving: roles
      .filter((r) => matrix[r.key].includes("giving.view.all") || matrix[r.key].includes("giving.view.own"))
      .map((r) => r.key),
  };
}

// ── audit log ────────────────────────────────────────────────────────────────

function safeJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export async function auditLog(user: SessionUser, q: { page?: number; action?: string; entityType?: string; search?: string }) {
  const where: any = { orgId: user.orgId };
  if (q.action) where.action = q.action;
  if (q.entityType) where.entityType = q.entityType;
  if (q.search?.trim()) where.actorLabel = { contains: q.search.trim() };
  const page = Math.max(1, q.page ?? 1);
  const pageSize = 25;
  const [total, rows] = await Promise.all([
    db.auditLog.count({ where }),
    db.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return {
    total,
    page,
    pageSize,
    items: rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      actorLabel: r.actorLabel,
      actorType: r.actorType,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      before: safeJson(r.before),
      after: safeJson(r.after),
      ip: r.ip,
      // Let viewers see whether this entry is covered by the hash chain.
      integrity: r.hash ? "chained" as const : "legacy" as const,
    })),
  };
}

/** Audit tamper check for the current tenant (requires audit.view). */
export async function auditIntegrity(user: SessionUser) {
  return verifyAuditChain(user.orgId);
}

// ── admin-initiated password reset ──────────────────────────────────────────

/**
 * Issue a single-use, 15-minute password-reset link for another user in the
 * same church. The reset itself goes through the SAME public token flow as
 * "forgot password", so the admin never sees or chooses the new password.
 * Tenant scoped: a target must have an active membership in this org.
 */
export async function adminResetPassword(
  user: SessionUser,
  userId: string,
  origin: string,
  meta: { ip?: string; userAgent?: string },
) {
  if (!can(user, "admin.manage")) throw forbidden("Resetting passwords requires admin.manage.");
  const target = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, status: true },
  });
  if (!target) throw notFound("User not found.");
  const membership = await db.membership.findFirst({ where: { userId, orgId: user.orgId } });
  if (!membership) throw notFound("That user does not belong to your church.");

  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + 15 * 60_000);
  await db.authToken.create({
    data: { userId, purpose: "password_reset", tokenHash, expiresAt },
  });
  const link = `${origin.replace(/\/$/, "")}/?reset=${token}`;

  let emailed = false;
  let emailError: string | null = null;
  if (await emailActive(user.orgId)) {
    const displayName = target.name || target.email;
    const result = await deliverEmail(
      user.orgId,
      target.email,
      "Reset your ChurchOS password",
      `Hello ${displayName},\n\nAn administrator requested a password reset for your ChurchOS account. Open this link within 15 minutes to choose a new password:\n\n${link}\n\nIf you didn't expect this, you can ignore the message — your password has not changed.`,
      `<p>Hello ${displayName},</p><p>An administrator requested a password reset for your ChurchOS account. <a href="${link}">Choose a new password</a> within 15 minutes.</p><p>If you didn't expect this, you can ignore this message — your password has not changed.</p>`,
    );
    emailed = result.ok;
    emailError = result.error ?? null;
  }

  await audit({
    orgId: user.orgId,
    actor: user,
    action: "admin.password_reset",
    entityType: "user",
    entityId: userId,
    after: { email: target.email, emailed, expiresAt: expiresAt.toISOString() },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return {
    ok: true,
    link,
    emailed,
    emailError: emailed ? null : emailError,
    email: target.email,
    expiresAt: expiresAt.toISOString(),
  };
}

// ── first-run setup status ───────────────────────────────────────────────────

export interface SetupStatus {
  steps: { key: string; label: string; description: string; href: string; done: boolean }[];
  complete: boolean;
}

/**
 * Progress through the first-run checklist. Read-only booleans + counts only
 * (no sensitive payloads), safe for any staff viewer — the dashboard gates the
 * widget client-side by the same permissions as each target module.
 */
export async function setupStatus(user: SessionUser): Promise<SetupStatus> {
  const orgId = user.orgId;
  const [people, staffUsers, funds, groups, eventsUpcoming, logoKey] = await Promise.all([
    db.person.count({ where: { orgId, status: { notIn: ["archived", "deceased"] } } }),
    db.membership.count({ where: { orgId, user: { is: { status: { not: "disabled" } } } } }),
    db.fund.count({ where: { orgId } }),
    db.group.count({ where: { orgId, deletedAt: null } }),
    db.event.count({ where: { orgId, status: "scheduled", startsAt: { gte: new Date() } } }),
    (async () => {
      const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
      const s = j<Record<string, unknown>>(org?.settings, {});
      return typeof s?.logoStorageKey === "string" && s.logoStorageKey ? true : false;
    })(),
  ]);

  const steps = [
    { key: "logo", label: "Upload your church logo", description: "Brand the workspace for your team and guest pages.", href: "admin", done: logoKey },
    { key: "people", label: "Add or import your people", description: people > 0 ? `${people} people in the directory.` : "Bulk-import from a CSV or add them one by one.", href: "people", done: people > 0 },
    { key: "team", label: "Invite your team", description: staffUsers > 1 ? `${staffUsers} staff accounts active.` : "Give leaders and admins their own sign-in.", href: "admin", done: staffUsers > 1 },
    { key: "funds", label: "Set up giving funds", description: funds > 0 ? `${funds} funds configured.` : "Tithe, building, missions — create the funds you collect for.", href: "giving", done: funds > 0 },
    { key: "groups", label: "Create departments or groups", description: groups > 0 ? `${groups} groups active.` : "Organize people into ministries, classes and teams.", href: "groups", done: groups > 0 },
    { key: "events", label: "Schedule your first event", description: eventsUpcoming > 0 ? `${eventsUpcoming} upcoming on the calendar.` : "A Sunday service, rehearsal or meeting.", href: "events", done: eventsUpcoming > 0 },
  ];

  return { steps, complete: steps.every((s) => s.done) };
}

// ── settings ─────────────────────────────────────────────────────────────────

export async function getSettings(user: SessionUser) {
  const org = await db.organization.findUnique({ where: { id: user.orgId } });
  if (!org) throw notFound("Organization not found.");
  const primaryCampus = await db.campus.findFirst({
    where: { orgId: org.id },
    orderBy: [{ isPrimary: "desc" }, { name: "asc" }],
  });
  const settings = j<Record<string, any>>(org.settings, {});
  const logoUrl = await resolveOrgLogoUrl(org.id, org.settings);
  const logoStorageKey = typeof settings?.logoStorageKey === "string" ? settings.logoStorageKey : null;
  return {
    org: {
      name: org.name,
      legalName: org.registeredLegalName ?? org.name,
      denomination: org.denomination ?? "",
      foundedYear: org.foundedOn ? new Date(org.foundedOn).getFullYear() : null,
      headPastorName: org.headPastorName ?? "",
      headPastorPhone: org.headPastorPhone ?? "",
      headPastorEmail: org.headPastorEmail ?? "",
      timezone: org.timezone,
      currency: org.currency,
      plan: org.plan,
      fiscalYearStartMonth: org.fiscalYearStartMonth,
      primaryCampusName: primaryCampus?.name ?? null,
    },
    settings: {
      monthlyBudgetCents: settings?.monthlyBudgetCents ?? null,
      quietHours: settings?.quietHours ?? null,
      logoUrl,
      logoStorageKey,
    },
  };
}

export async function updateSettings(user: SessionUser, body: any, meta: { ip?: string; userAgent?: string }) {
  if (!user.roleKeys.includes("owner")) throw forbidden("Only owners can change organization settings.");
  const org = await db.organization.findUnique({ where: { id: user.orgId } });
  if (!org) throw notFound("Organization not found.");
  const beforeSettings = j<Record<string, unknown>>(org.settings, {});

  const orgData: any = {};
  for (const k of ["name", "timezone", "currency", "plan"] as const) {
    if (body?.[k] !== undefined) orgData[k] = String(body[k]);
  }
  if (body?.fiscalYearStartMonth !== undefined) orgData.fiscalYearStartMonth = Math.round(Number(body.fiscalYearStartMonth)) || 1;

  // Church profile edits (admin/owner only — writes remain gated above).
  const legalName = typeof body?.legalName === "string" ? body.legalName.trim() : "";
  const denomination = typeof body?.denomination === "string" ? body.denomination.trim() : "";
  const headPastorName = typeof body?.headPastorName === "string" ? body.headPastorName.trim() : "";
  const headPastorPhone = typeof body?.headPastorPhone === "string" ? body.headPastorPhone.trim() : "";
  const headPastorEmail = typeof body?.headPastorEmail === "string" ? body.headPastorEmail.trim() : "";
  const foundedYearRaw = body?.foundedYear === undefined || body?.foundedYear === null ? null : Number(body.foundedYear);
  const foundedYear = Number.isFinite(foundedYearRaw) ? foundedYearRaw : null;

  // Apply each profile field only when the request actually carries it, so a
  // settings-only save (e.g. the logo upload) never blanks the church profile.
  const hasOrgProfile = ["legalName", "denomination", "foundedYear", "headPastorName", "headPastorPhone", "headPastorEmail"]
    .some((k) => body?.[k] !== undefined);
  if (hasOrgProfile) {
    if (body?.legalName !== undefined) orgData.registeredLegalName = legalName || null;
    if (body?.denomination !== undefined) orgData.denomination = denomination || null;
    if (body?.foundedYear !== undefined) orgData.foundedOn = foundedYear ? new Date(Date.UTC(foundedYear, 0, 1)) : null;
    if (body?.headPastorName !== undefined) orgData.headPastorName = headPastorName || null;
    if (body?.headPastorPhone !== undefined) orgData.headPastorPhone = headPastorPhone || null;
    if (body?.headPastorEmail !== undefined) orgData.headPastorEmail = headPastorEmail || null;
  }

  let mergedSettings = beforeSettings;
  if (body?.settings && typeof body.settings === "object") {
    mergedSettings = { ...beforeSettings, ...body.settings };
  }
  // Church logo writes: explicit external URL (logoUrl) or uploaded-file ref (logoStorageKey).
  if (body?.logoUrl !== undefined) mergedSettings = { ...mergedSettings, logoUrl: typeof body.logoUrl === "string" && body.logoUrl.trim() ? body.logoUrl.trim() : null };
  if (body?.logoStorageKey !== undefined) mergedSettings = { ...mergedSettings, logoStorageKey: typeof body.logoStorageKey === "string" && body.logoStorageKey.trim() ? body.logoStorageKey.trim() : null };

  const nextOrgData: any = { ...orgData };
  if (Object.keys(mergedSettings).length) nextOrgData.settings = JSON.stringify(mergedSettings);
  const mergedChanged = JSON.stringify(mergedSettings ?? {}) !== JSON.stringify(beforeSettings ?? {});
  if (!Object.keys(nextOrgData).length && !mergedChanged) throw badRequest("Nothing to update.");

  const updated = await db.organization.update({ where: { id: org.id }, data: nextOrgData });

  // A replaced/removed uploaded logo leaves an orphaned asset behind; delete it
  // unless it is still a live DMS version (legacy uploads were documents).
  const oldLogoKey = typeof beforeSettings.logoStorageKey === "string" ? beforeSettings.logoStorageKey.trim() : "";
  const nextLogoKey = typeof mergedSettings.logoStorageKey === "string" ? mergedSettings.logoStorageKey.trim() : "";
  if (oldLogoKey && oldLogoKey !== nextLogoKey) {
    const stillReferenced = await db.documentVersion.findFirst({
      where: { orgId: user.orgId, storageKey: oldLogoKey },
      select: { id: true },
    });
    if (!stillReferenced) await storage.remove(oldLogoKey).catch(() => {});
  }

  await audit({
    orgId: user.orgId, actor: user, action: "settings.update", entityType: "organization", entityId: org.id,
    before: { name: org.name, legalName: org.registeredLegalName, denomination: org.denomination, settings: beforeSettings },
    after: { name: updated.name, legalName: updated.registeredLegalName, denomination: updated.denomination, settings: j(updated.settings, {}) },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return { ok: true, org: { name: updated.name, legalName: updated.registeredLegalName, denomination: updated.denomination } };
}

// ── CSV imports ──────────────────────────────────────────────────────────────

/** Minimal CSV parser: quoted fields, "" escapes, CRLF-safe. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      cur.push(field);
      field = "";
    } else if (c === "\n") {
      cur.push(field);
      field = "";
      rows.push(cur);
      cur = [];
    } else if (c !== "\r") {
      field += c;
    }
  }
  if (field.length || cur.length) {
    cur.push(field);
    rows.push(cur);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

const FIELD_ALIASES: Record<string, string> = {
  first_name: "firstName", firstname: "firstName", "first name": "firstName",
  last_name: "lastName", lastname: "lastName", "last name": "lastName",
  email: "email", email_address: "email",
  phone: "phone", mobile: "phone", cell: "phone",
  birthdate: "birthdate", birthday: "birthdate", dob: "birthdate", date_of_birth: "birthdate",
};

interface CsvPerson {
  row: number;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  birthdate: string;
}

/** Parse + validate. A row is valid when it has a first_name and a way to contact (email or phone). */
function parseAndValidate(csvText: string) {
  const rows = parseCsv(csvText);
  if (!rows.length) return { headers: [] as string[], people: [] as CsvPerson[], errors: [] as { row: number; reason: string }[] };
  const headers = rows[0].map((h) => h.trim());
  const fieldMap: (string | null)[] = headers.map((h) => FIELD_ALIASES[h.toLowerCase()] ?? null);

  const people: CsvPerson[] = [];
  const errors: { row: number; reason: string }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const values = rows[i];
    const rec: any = {};
    fieldMap.forEach((f, idx) => {
      if (f && values[idx] !== undefined) rec[f] = String(values[idx]).trim();
    });
    const rowNo = i + 1; // 1-based including header
    if (!rec.firstName) {
      errors.push({ row: rowNo, reason: "Missing first_name." });
      continue;
    }
    if (!rec.email && !rec.phone) {
      errors.push({ row: rowNo, reason: "Missing contact info (email or phone)." });
      continue;
    }
    people.push({
      row: rowNo,
      firstName: rec.firstName,
      lastName: rec.lastName ?? "",
      email: rec.email ? rec.email.toLowerCase() : "",
      phone: rec.phone ?? "",
      birthdate: rec.birthdate ?? "",
    });
  }
  return { headers, people, errors };
}

/** Exact email/phone duplicates already in the DB (or earlier in the same file). */
async function findDuplicates(orgId: string, people: CsvPerson[]) {
  const emails = [...new Set(people.map((p) => p.email).filter(Boolean))];
  const phones = [...new Set(people.map((p) => p.phone).filter(Boolean))];
  const existing = await db.person.findMany({
    where: {
      orgId,
      deletedAt: null,
      OR: [...(emails.length ? [{ email: { in: emails } }] : []), ...(phones.length ? [{ phone: { in: phones } }] : [])],
    },
    select: { email: true, phone: true },
  });
  const dupValues = new Set<string>();
  for (const e of existing) {
    if (e.email) dupValues.add(e.email.toLowerCase());
    if (e.phone) dupValues.add(e.phone);
  }
  const seen = new Set<string>();
  const duplicateRows = new Set<number>();
  for (const p of people) {
    const isDup =
      (p.email && (dupValues.has(p.email) || seen.has(p.email))) ||
      (p.phone && (dupValues.has(p.phone) || seen.has(p.phone)));
    if (isDup) duplicateRows.add(p.row);
    if (p.email) seen.add(p.email);
    if (p.phone) seen.add(p.phone);
  }
  return duplicateRows;
}

export async function listImports(user: SessionUser) {
  const jobs = await db.importJob.findMany({ where: { orgId: user.orgId }, orderBy: { createdAt: "desc" }, take: 50 });
  return {
    items: jobs.map((job) => ({
      id: job.id,
      fileName: job.fileName,
      status: job.status,
      stats: j<any>(job.stats, null),
      createdByName: job.createdByName,
      createdAt: job.createdAt,
    })),
  };
}

export async function stageImport(user: SessionUser, input: { csvText?: string; fileName?: string }, meta: { ip?: string; userAgent?: string }) {
  if (!input?.csvText?.trim()) throw badRequest("csvText is required.");
  const parsed = parseCsv(input.csvText);
  const { headers, people, errors } = parseAndValidate(input.csvText);
  const duplicateRows = await findDuplicates(user.orgId, people);

  const stats = {
    rows: Math.max(0, parsed.length - 1),
    valid: people.length,
    duplicates: duplicateRows.size,
    errors,
  };
  const mapping = { columns: headers, fields: FIELD_ALIASES, note: "supported: first_name, last_name, email, phone, birthdate" };

  const job = await db.importJob.create({
    data: {
      orgId: user.orgId,
      kind: "people",
      source: "csv",
      fileName: input.fileName || "import.csv",
      rawContent: input.csvText,
      mapping: JSON.stringify(mapping),
      status: "staged",
      stats: JSON.stringify(stats),
      createdByName: user.name,
    },
  });
  await audit({
    orgId: user.orgId, actor: user, action: "import.stage", entityType: "import_job", entityId: job.id,
    after: { fileName: job.fileName, rows: stats.rows, valid: stats.valid, duplicates: stats.duplicates },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return { id: job.id, stats, mapping };
}

export async function commitImport(user: SessionUser, id: string, meta: { ip?: string; userAgent?: string }) {
  const job = await db.importJob.findFirst({ where: { id, orgId: user.orgId } });
  if (!job) throw notFound("Import job not found.");
  if (job.status !== "staged") throw badRequest(`Only staged imports can be committed (current status: ${job.status}).`);
  if (!job.rawContent) throw badRequest("Import job has no staged content.");

  const { people, errors } = parseAndValidate(job.rawContent);
  const duplicateRows = await findDuplicates(user.orgId, people);

  let created = 0;
  let duplicates = 0;
  for (const p of people) {
    if (duplicateRows.has(p.row)) {
      duplicates += 1;
      continue;
    }
    await db.person.create({
      data: {
        orgId: user.orgId,
        firstName: p.firstName,
        lastName: p.lastName,
        email: p.email || undefined,
        phone: p.phone || undefined,
        birthdate: p.birthdate ? new Date(`${p.birthdate}T00:00:00.000Z`) : undefined,
        status: "active",
        lifecycleStage: "guest",
        importBatchId: job.id,
      },
    });
    created += 1;
  }

  await db.importJob.update({ where: { id: job.id }, data: { status: "committed", committedAt: new Date() } });
  await audit({
    orgId: user.orgId, actor: user, action: "import.commit", entityType: "import_job", entityId: job.id,
    after: { created, duplicates, errors: errors.length, fileName: job.fileName },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return { created, duplicates };
}

export async function rollbackImport(user: SessionUser, id: string, meta: { ip?: string; userAgent?: string }) {
  const job = await db.importJob.findFirst({ where: { id, orgId: user.orgId } });
  if (!job) throw notFound("Import job not found.");
  if (job.status !== "committed" || !job.committedAt) throw badRequest("Only committed imports can be rolled back.");
  const SEVEN_DAYS = 7 * 24 * 3600 * 1000;
  if (Date.now() - job.committedAt.getTime() > SEVEN_DAYS) {
    throw badRequest("Rollback window (7 days) has passed.");
  }
  const deleted = await db.person.updateMany({
    where: { orgId: user.orgId, importBatchId: job.id, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  await db.importJob.update({
    where: { id: job.id },
    data: { status: "rolled_back", rolledBackAt: new Date() },
  });
  await audit({
    orgId: user.orgId, actor: user, action: "import.rollback", entityType: "import_job", entityId: job.id,
    before: { status: "committed" }, after: { status: "rolled_back", rolledBack: deleted.count },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return { rolledBack: deleted.count };
}
