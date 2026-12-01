import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, notFound } from "@/server/http";
import type { SessionUser } from "@/server/permissions";

/**
 * Tenant data export & backup (backend only) — the trust-builder for church
 * administrators: "your data is yours".
 *
 *  • Self-service: an admin exports the whole tenant (JSON snapshot or Excel
 *    workbook) on demand — every export is audited, like people exports.
 *  • Partner weekly backup: lazily triggered when the partner console opens
 *    (house style — there is no cron in this build). Active orgs with no
 *    backup in the last 7 days get a JSON snapshot written to disk, recorded
 *    in BackupRecord and downloadable from the partner console.
 *
 * Files live under <projectRoot>/backup/<orgId>/ — relative paths only in
 * the database, and every read re-verifies the resolved path stays inside
 * the backup root (no traversal).
 */

const BACKUP_ROOT = path.join(process.cwd(), "backup");
const WEEK_MS = 7 * 24 * 3600_000;
const MAX_SHEET_ROWS = 20_000; // per-sheet cap for the Excel export
const WEEKLY_BATCH = 3; // orgs backed up per lazy trigger

/** Org-scoped tables in the snapshot. camelCase prisma delegate names. */
const EXPORT_TABLES: Array<{ model: string; label: string }> = [
  { model: "person", label: "People" },
  { model: "household", label: "Households" },
  { model: "householdMember", label: "Household members" },
  { model: "personRelationship", label: "Relationships" },
  { model: "stageHistory", label: "Stage history" },
  { model: "personNote", label: "Person notes" },
  { model: "tag", label: "Tags" },
  { model: "personTag", label: "Person tags" },
  { model: "customFieldDefinition", label: "Custom fields" },
  { model: "membership", label: "Memberships" },
  { model: "role", label: "Roles" },
  { model: "roleAssignment", label: "Role assignments" },
  { model: "group", label: "Groups" },
  { model: "groupMember", label: "Group members" },
  { model: "event", label: "Events" },
  { model: "checkinSession", label: "Check-in sessions" },
  { model: "attendanceRecord", label: "Attendance" },
  { model: "eventRegistration", label: "Event registrations" },
  { model: "fund", label: "Funds" },
  { model: "donation", label: "Donations" },
  { model: "donationSplit", label: "Donation splits" },
  { model: "batch", label: "Batches" },
  { model: "pledge", label: "Pledges" },
  { model: "recurringGift", label: "Recurring gifts" },
  { model: "message", label: "Messages" },
  { model: "messageRecipient", label: "Message recipients" },
  { model: "communicationPreference", label: "Consent ledger" },
  { model: "volunteerRole", label: "Volunteer roles" },
  { model: "assignment", label: "Assignments" },
  { model: "blockoutDate", label: "Blockout dates" },
  { model: "careCase", label: "Care cases" },
  { model: "careNote", label: "Care notes" },
  { model: "prayerRequest", label: "Prayer requests" },
  { model: "workflow", label: "Workflows" },
  { model: "workflowRun", label: "Workflow runs" },
  { model: "auditLog", label: "Audit log" },
];

/** Sheet names/labels per table key (Users is fetched separately — see fetchOrgUsers). */
const SHEET_LABELS: Record<string, string> = {
  ...Object.fromEntries(EXPORT_TABLES.map((t) => [t.model, t.label])),
  user: "Users",
};

/** Fetch one org-scoped table for the snapshot. */
async function fetchTable(delegate: string, orgId: string): Promise<Record<string, unknown>[]> {
  // join tables without an orgId column — scope them through their org-owned parent
  if (delegate === "householdMember") {
    const households = await db.household.findMany({ where: { orgId }, select: { id: true } });
    if (!households.length) return [];
    return db.householdMember.findMany({
      where: { householdId: { in: households.map((h) => h.id) } },
      take: 100_000,
    }) as Promise<Record<string, unknown>[]>;
  }
  if (delegate === "personTag") {
    const people = await db.person.findMany({ where: { orgId }, select: { id: true } });
    if (!people.length) return [];
    return db.personTag.findMany({
      where: { personId: { in: people.map((p) => p.id) } },
      take: 100_000,
    }) as Promise<Record<string, unknown>[]>;
  }
  const client = (db as unknown as Record<string, { findMany: (args: { where: Record<string, string>; take?: number }) => Promise<Record<string, unknown>[]> }>)[delegate];
  if (!client?.findMany) return [];
  return client.findMany({ where: { orgId }, take: 100_000 });
}

/**
 * Users are GLOBAL (email unique platform-wide) — they must be fetched
 * through this org's memberships only, and password hashes never leave the
 * server: the login credential column is stripped at the source.
 */
async function fetchOrgUsers(orgId: string): Promise<Record<string, unknown>[]> {
  const memberships = await db.membership.findMany({
    where: { orgId },
    select: {
      user: {
        select: {
          id: true, email: true, name: true, status: true, mfaEnforced: true,
          mustChangePassword: true, lastLoginAt: true, createdAt: true, preferences: true,
        },
      },
    },
  });
  return memberships.map((m) => m.user as Record<string, unknown>);
}

export type BackupFormat = "json" | "xlsx";

export interface TenantSnapshot {
  tableCounts: Record<string, number>;
  json: () => string;
  xlsx: () => Promise<Buffer>;
}

/** Gather every table (single pass) and expose it as JSON and/or Excel. */
async function gatherSnapshot(orgId: string): Promise<TenantSnapshot> {
  const data: Record<string, Record<string, unknown>[]> = {};
  const tableCounts: Record<string, number> = {};
  for (const t of EXPORT_TABLES) {
    const rows = await fetchTable(t.model, orgId);
    data[t.model] = rows;
    tableCounts[t.model] = rows.length;
  }
  const users = await fetchOrgUsers(orgId);
  data.user = users;
  tableCounts.user = users.length;
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { name: true, slug: true, createdAt: true } });
  return {
    tableCounts,
    json: () =>
      JSON.stringify(
        {
          format: "gracechms-tenant-export",
          version: 1,
          exportedAt: new Date().toISOString(),
          organization: org ?? { id: orgId },
          tables: data,
        },
        null,
        2,
      ),
    xlsx: async () => {
      const wb = new ExcelJS.Workbook();
      wb.creator = "Grace ChMS";
      wb.created = new Date();
      // summary sheet first
      const summary = wb.addWorksheet("Summary");
      summary.addRow(["Grace ChMS — tenant data export"]);
      summary.addRow(["Organization", org?.name ?? orgId]);
      summary.addRow(["Exported at", new Date().toISOString()]);
      summary.addRow([]);
      summary.addRow(["Table", "Rows"]);
      for (const [key, label] of Object.entries(SHEET_LABELS)) summary.addRow([label, tableCounts[key] ?? 0]);
      for (const [key, label] of Object.entries(SHEET_LABELS)) {
        const rows = data[key] ?? [];
        if (!rows.length) continue;
        const ws = wb.addWorksheet(label.slice(0, 31)); // Excel sheet-name limit
        const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        ws.addRow(headers);
        for (const row of rows.slice(0, MAX_SHEET_ROWS)) {
          ws.addRow(
            headers.map((h) => {
              const v = row[h];
              if (v instanceof Date) return v.toISOString();
              if (v !== null && typeof v === "object") return JSON.stringify(v);
              return (v ?? null) as ExcelJS.CellValue;
            }),
          );
        }
        ws.getRow(1).font = { bold: true };
      }
      const buffer = await wb.xlsx.writeBuffer();
      return Buffer.from(buffer);
    },
  };
}

/* ───────────────────────────── run / list / read ───────────────────────────── */

export interface BackupRow {
  id: string;
  orgId: string;
  kind: string;
  format: string;
  sizeBytes: number;
  tableCounts: Record<string, number>;
  createdByName: string | null;
  createdAt: string;
}

function toRow(r: {
  id: string;
  orgId: string;
  kind: string;
  format: string;
  sizeBytes: number;
  tableCounts: string | null;
  createdByName: string | null;
  createdAt: Date;
}): BackupRow {
  return {
    id: r.id,
    orgId: r.orgId,
    kind: r.kind,
    format: r.format,
    sizeBytes: r.sizeBytes,
    tableCounts: r.tableCounts ? JSON.parse(r.tableCounts) : {},
    createdByName: r.createdByName,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function runBackup(
  actor: { userId?: string; name?: string } | null,
  orgId: string,
  kind: "manual" | "weekly",
  format: BackupFormat,
  meta: { ip?: string; userAgent?: string } = {},
): Promise<BackupRow> {
  if (!["manual", "weekly"].includes(kind)) throw badRequest("kind must be manual or weekly.");
  if (!["json", "xlsx"].includes(format)) throw badRequest("format must be json or xlsx.");
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
  if (!org) throw notFound("Organization not found.");

  const snapshot = await gatherSnapshot(orgId);
  const dir = path.join(BACKUP_ROOT, orgId);
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const relPath = path.join(orgId, `${stamp}-${kind}.${format}`);
  const absPath = path.join(BACKUP_ROOT, relPath);
  const content = format === "json" ? Buffer.from(snapshot.json(), "utf8") : await snapshot.xlsx();
  await writeFile(absPath, content);

  const record = await db.backupRecord.create({
    data: {
      orgId,
      kind,
      format,
      sizeBytes: content.length,
      path: relPath.split(path.sep).join("/"), // forward slashes in the DB, always
      tableCounts: JSON.stringify(snapshot.tableCounts),
      createdById: actor?.userId ?? null,
      createdByName: actor?.name ?? (kind === "weekly" ? "Weekly auto-backup" : null),
    },
  });
  await audit({
    orgId,
    actor: { membershipId: undefined as unknown as string, name: actor?.name ?? (kind === "weekly" ? "Weekly auto-backup" : "System") },
    actorType: actor?.userId ? "user" : "system",
    action: "tenant.backup.create",
    entityType: "backup",
    entityId: record.id,
    after: { kind, format, sizeBytes: content.length, tables: snapshot.tableCounts },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return toRow(record);
}

export async function listBackupsByOrg(orgId: string, take = 50): Promise<BackupRow[]> {
  const rows = await db.backupRecord.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take });
  return rows.map(toRow);
}

export async function listLatestBackupPerOrg(): Promise<Map<string, BackupRow>> {
  const rows = await db.backupRecord.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  const map = new Map<string, BackupRow>();
  for (const r of rows) {
    if (!map.has(r.orgId)) map.set(r.orgId, toRow(r));
  }
  return map;
}

/** Stream a backup file — path-traversal safe, org-scoped. */
export async function readBackupFile(
  orgId: string,
  backupId: string,
): Promise<{ content: Buffer; format: string; filename: string }> {
  const record = await db.backupRecord.findFirst({ where: { id: backupId, orgId } });
  if (!record) throw notFound("Backup not found.");
  const absPath = path.join(BACKUP_ROOT, record.path);
  if (!absPath.startsWith(BACKUP_ROOT + path.sep) || !absPath.startsWith(path.join(BACKUP_ROOT, orgId) + path.sep)) {
    throw badRequest("Invalid backup path.");
  }
  try {
    await stat(absPath);
  } catch {
    throw notFound("Backup file is missing from disk (it may have been cleaned up).");
  }
  const content = await readFile(absPath);
  return {
    content,
    format: record.format,
    filename: absPath.split(path.sep).pop() ?? `backup.${record.format}`,
  };
}

/* ───────────────────────────── weekly lazy job ───────────────────────────── */

let weeklyInFlight = false;

/**
 * Weekly auto-backup, lazily triggered (no cron in this build): every ACTIVE
 * org with no backup in the last 7 days gets a JSON snapshot. Bounded to
 * WEEKLY_BATCH orgs per call so a console open never does heavy IO for long.
 */
export async function ensureWeeklyBackups(): Promise<number> {
  if (weeklyInFlight) return 0;
  weeklyInFlight = true;
  try {
    const orgs = await db.organization.findMany({
      where: { deletedAt: null, status: "active" },
      select: { id: true },
      take: 100,
    });
    const recent = await db.backupRecord.findMany({
      where: { createdAt: { gte: new Date(Date.now() - WEEK_MS) }, kind: "weekly" },
      select: { orgId: true },
    });
    const covered = new Set(recent.map((r) => r.orgId));
    const due = orgs.filter((o) => !covered.has(o.id)).slice(0, WEEKLY_BATCH);
    let created = 0;
    for (const org of due) {
      try {
        await runBackup(null, org.id, "weekly", "json");
        created++;
      } catch {
        // never let a backup failure break the partner console — next open retries
      }
    }
    return created;
  } finally {
    weeklyInFlight = false;
  }
}
