import { route } from "@/server/api/router";
import * as reports from "@/server/services/reports";
import * as dataHealth from "@/server/services/data-health";
import * as reportExport from "@/server/services/report-export";

/**
 * Reports routes (thin controllers — all logic in services).
 * Everything below requires reports.view; the dashboard and dictionary
 * read the same definitions.
 */
export function registerReportRoutes() {
  route({
    method: "GET", pattern: "reports/this-week", permission: "reports.view",
    handler: async (ctx) => reports.thisWeekReport(ctx.user!),
  });

  route({
    method: "GET", pattern: "reports/attendance", permission: "reports.view",
    handler: async (ctx) => reports.attendanceReport(ctx.user!, Number(ctx.query.get("weeks") ?? 12)),
  });

  route({
    method: "GET", pattern: "reports/giving", permission: "reports.view",
    handler: async (ctx) => reports.givingReport(ctx.user!, Number(ctx.query.get("months") ?? 12)),
  });

  route({
    method: "GET", pattern: "reports/groups", permission: "reports.view",
    handler: async (ctx) => reports.groupsReport(ctx.user!),
  });

  route({
    method: "GET", pattern: "reports/volunteers", permission: "reports.view",
    handler: async (ctx) => reports.volunteersReport(ctx.user!),
  });

  route({
    method: "GET", pattern: "reports/new-people", permission: "reports.view",
    handler: async (ctx) => reports.newPeopleReport(ctx.user!, Number(ctx.query.get("days") ?? 30)),
  });

  // Data health — duplicates, missing contact details, birthdays & anniversaries this week.
  route({
    method: "GET", pattern: "reports/data-health", permission: "reports.view",
    handler: async (ctx) => dataHealth.dataHealthReport(ctx.user!),
  });

  route({
    method: "GET", pattern: "reports/metric-dictionary", permission: "reports.view",
    handler: async (ctx) => reports.metricDictionary(),
  });

  // Export + email delivery — built from the same report services as the views.
  route({
    method: "GET", pattern: "reports/export/:kind", permission: "reports.view",
    handler: async (ctx) => {
      const format = ctx.query.get("format") === "csv" ? "csv" : "xlsx";
      const out = await reportExport.exportReport(ctx.user!, ctx.params.kind, format, ctx.query);
      return new Response(out.body as BodyInit, {
        headers: {
          "content-type": out.mime,
          "content-disposition": `attachment; filename="${out.filename}"`,
          "cache-control": "no-store",
        },
      });
    },
  });

  route({
    method: "POST", pattern: "reports/deliver", permission: "reports.view",
    handler: async (ctx) =>
      reportExport.emailReport(
        ctx.user!,
        {
          kind: String(ctx.body?.kind ?? ""),
          to: String(ctx.body?.to ?? ""),
          weeks: ctx.body?.weeks != null ? String(ctx.body.weeks) : undefined,
          months: ctx.body?.months != null ? String(ctx.body.months) : undefined,
          days: ctx.body?.days != null ? String(ctx.body.days) : undefined,
        },
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      ),
  });
}
