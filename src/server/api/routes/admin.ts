import { route } from "@/server/api/router";
import * as admin from "@/server/services/admin";
import * as integrations from "@/server/services/integrations";
import * as backup from "@/server/services/backup";
import { optStr } from "@/server/api/body";

/**
 * Admin routes (thin controllers — all logic in services).
 * Settings PUT declares admin.view at the gate; the owner-only rule is
 * enforced inside the service (roleKeys check) and audited.
 */
export function registerAdminRoutes() {
  route({
    method: "GET", pattern: "admin/permission-matrix", permission: "admin.view",
    handler: async (ctx) => admin.permissionMatrix(ctx.user!),
  });

  // First-run checklist progress — read-only booleans/counts; any staff viewer
  // of the dashboard may read it (widgets deep-link to their modules).
  route({
    method: "GET", pattern: "admin/setup-status", permission: "reports.view",
    handler: async (ctx) => admin.setupStatus(ctx.user!),
  });

  // Admin issues a one-time reset link (and emails it when SMTP is configured).
  route({
    method: "POST", pattern: "admin/users/:userId/reset-password", permission: "admin.manage",
    handler: async (ctx) => admin.adminResetPassword(
      ctx.user!, ctx.params.userId, new URL(ctx.req.url).origin,
      { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
    ),
  });

  route({
    method: "GET", pattern: "audit-log", permission: "audit.view",
    handler: async (ctx) =>
      admin.auditLog(ctx.user!, {
        page: Number(ctx.query.get("page") ?? 1),
        action: ctx.query.get("action") ?? undefined,
        entityType: ctx.query.get("entityType") ?? undefined,
        search: ctx.query.get("search") ?? undefined,
      }),
  });

  // Tamper-evidence check over the tenant's hash-chained audit trail.
  route({
    method: "GET", pattern: "audit-log/integrity", permission: "audit.view",
    handler: async (ctx) => admin.auditIntegrity(ctx.user!),
  });

  route({
    method: "GET", pattern: "admin/settings", permission: "admin.view",
    handler: async (ctx) => admin.getSettings(ctx.user!),
  });

  route({
    method: "PUT", pattern: "admin/settings", permission: "admin.view",
    handler: async (ctx) => admin.updateSettings(ctx.user!, ctx.body, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  // ── Integrations: email server (SMTP) & SMS API ────────────────────────────
  // Reads need admin.view; writes/tests are owner-only (enforced inside the
  // service, mirroring the org-settings rule) and audited. Secrets are stored
  // AES-256-GCM encrypted and only ever returned masked.
  route({
    method: "GET", pattern: "admin/integrations", permission: "admin.view",
    handler: async (ctx) => integrations.getIntegrations(ctx.user!),
  });

  route({
    method: "PUT", pattern: "admin/integrations/email", permission: "admin.view",
    handler: async (ctx) => integrations.updateEmailIntegration(ctx.user!, ctx.body, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "PUT", pattern: "admin/integrations/sms", permission: "admin.view",
    handler: async (ctx) => integrations.updateSmsIntegration(ctx.user!, ctx.body, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "POST", pattern: "admin/integrations/email/test", permission: "admin.view",
    handler: async (ctx) => integrations.testEmailIntegration(ctx.user!, { to: optStr(ctx.body?.to) }, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "POST", pattern: "admin/integrations/sms/test", permission: "admin.view",
    handler: async (ctx) => integrations.testSmsIntegration(ctx.user!, { to: optStr(ctx.body?.to) }, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "GET", pattern: "admin/imports", permission: "admin.view",
    handler: async (ctx) => admin.listImports(ctx.user!),
  });

  route({
    method: "POST", pattern: "admin/imports/stage", permission: "admin.view",
    handler: async (ctx) => admin.stageImport(ctx.user!, { csvText: optStr(ctx.body?.csvText), fileName: optStr(ctx.body?.fileName) }, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "POST", pattern: "admin/imports/:id/commit", permission: "admin.manage",
    handler: async (ctx) => admin.commitImport(ctx.user!, ctx.params.id, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "POST", pattern: "admin/imports/:id/rollback", permission: "admin.manage",
    handler: async (ctx) => admin.rollbackImport(ctx.user!, ctx.params.id, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  // ── tenant data export / backup (self-service) ───────────────────────────
  route({
    method: "GET", pattern: "admin/backups", permission: "admin.view",
    handler: async (ctx) => {
      // Lazy weekly job: opening the backup page tops up any org whose last
      // weekly snapshot is older than seven days (the partner console does the
      // same), so backups keep running without a scheduler.
      await backup.ensureWeeklyBackups().catch(() => 0);
      return { items: await backup.listBackupsByOrg(ctx.user!.orgId) };
    },
  });

  // Running a backup is an admin.manage action (exports everything) and is audited.
  route({
    method: "POST", pattern: "admin/backups", permission: "admin.manage",
    handler: async (ctx) =>
      backup.runBackup(
        { userId: ctx.user!.userId, name: ctx.user!.name },
        ctx.user!.orgId,
        "manual",
        optStr(ctx.body?.format) === "xlsx" ? "xlsx" : "json",
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      ),
  });

  route({
    method: "GET", pattern: "admin/backups/:id/download", permission: "admin.manage",
    handler: async (ctx) => {
      const file = await backup.readBackupFile(ctx.user!.orgId, ctx.params.id);
      return new Response(new Uint8Array(file.content), {
        status: 200,
        headers: {
          "content-type": file.format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/json",
          "content-disposition": `attachment; filename="${file.filename}"`,
          "cache-control": "no-store",
        },
      });
    },
  });
}
