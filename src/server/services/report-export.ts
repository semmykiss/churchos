import ExcelJS from "exceljs";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import * as reports from "@/server/services/reports";
import * as dataHealth from "@/server/services/data-health";
import { deliverEmail } from "@/server/services/integrations";

/**
 * Report export + email delivery. The workbook is built from the SAME service
 * functions the on-screen report uses, so a downloaded number can never
 * disagree with the dashboard. Generic flattening keeps new report fields
 * automatically exportable without per-report mapping code.
 */

const KINDS = ["this-week", "attendance", "giving", "groups", "volunteers", "new-people", "data-health"] as const;
export type ReportKind = (typeof KINDS)[number];

const LABELS: Record<ReportKind, string> = {
  "this-week": "This Week",
  attendance: "Attendance",
  giving: "Giving",
  groups: "Groups",
  volunteers: "Volunteers",
  "new-people": "New People",
  "data-health": "Data Health",
};

interface SheetData { name: string; headers: string[]; rows: unknown[][]; }

function cell(v: unknown): string | number {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? v : "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (Array.isArray(v)) {
    return v.map((x) => (x && typeof x === "object"
      ? Object.values(x as object).slice(0, 2).map((part) => cell(part)).join(": ")
      : cell(x))).join("; ");
  }
  if (typeof v === "object") {
    return Object.entries(v as object).slice(0, 3).map(([k, val]) => `${k}: ${cell(val)}`).join("; ");
  }
  return String(v);
}

function title(v: string): string {
  return v.replace(/[\[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 28) || "Data";
}

function collect(prefix: string, value: unknown, sheets: SheetData[], summary: [string, string | number][]) {
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const label = prefix ? `${prefix} ${key.replace(/([A-Z])/g, " $1")}` : key.replace(/([A-Z])/g, " $1");
    if (Array.isArray(val)) {
      const objects = val.filter((x) => x && typeof x === "object" && !Array.isArray(x));
      if (objects.length === val.length && objects.length > 0) {
        const headers = [...new Set(objects.flatMap((o) => Object.keys(o as object)))].slice(0, 24);
        sheets.push({
          name: title(label),
          headers: headers.map((h) => h.replace(/([A-Z])/g, " $1")),
          rows: objects.map((o) => headers.map((h) => cell((o as Record<string, unknown>)[h]))),
        });
      } else {
        sheets.push({ name: title(label), headers: ["Value"], rows: val.map((x) => [cell(x)]) });
      }
    } else if (val && typeof val === "object" && !(val instanceof Date)) {
      collect(`${label} ·`, val, sheets, summary);
    } else {
      summary.push([label, cell(val)]);
    }
  }
}

async function reportData(user: SessionUser, kind: ReportKind, q: URLSearchParams | Record<string, unknown>) {
  const get = (k: string) => (q instanceof URLSearchParams ? q.get(k) : (q as Record<string, unknown>)[k]);
  switch (kind) {
    case "this-week": return reports.thisWeekReport(user);
    case "attendance": return reports.attendanceReport(user, Number(get("weeks") ?? 12));
    case "giving": return reports.givingReport(user, Number(get("months") ?? 12));
    case "groups": return reports.groupsReport(user);
    case "volunteers": return reports.volunteersReport(user);
    case "new-people": return reports.newPeopleReport(user, Number(get("days") ?? 30));
    case "data-health": return dataHealth.dataHealthReport(user);
  }
}

function assertKind(kind: string): ReportKind {
  if (!(KINDS as readonly string[]).includes(kind)) throw notFound("Unknown report.");
  return kind as ReportKind;
}

async function buildSheets(user: SessionUser, kind: ReportKind, q: URLSearchParams | Record<string, unknown>) {
  const data = await reportData(user, kind, q);
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { name: true } });
  const sheets: SheetData[] = [];
  const summary: [string, string | number][] = [
    ["Church", org?.name ?? ""],
    ["Report", LABELS[kind]],
    ["Generated", new Date().toISOString()],
  ];
  collect("", data, sheets, summary);
  return { summary, sheets };
}

export async function exportReport(
  user: SessionUser,
  kindInput: string,
  format: "xlsx" | "csv",
  q: URLSearchParams,
): Promise<{ body: Uint8Array | string; filename: string; mime: string }> {
  // Exporting creates a portable copy of member-level report data. READ access
  // is for on-screen reporting only — downloads and email delivery need the
  // Reports CREATE rung (reports.board.generate), which is audited.
  if (!can(user, "reports.board.generate")) {
    throw forbidden("Exporting and emailing reports requires the Reports Create level (reports.board.generate).");
  }
  const kind = assertKind(kindInput);
  const { summary, sheets } = await buildSheets(user, kind, q);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `churchos-${kind}-${stamp}`;

  if (format === "csv") {
    const first = sheets[0] ?? { headers: ["Metric", "Value"], rows: summary.map(([k, v]) => [k, v]) };
    const quote = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [first.headers.map(quote).join(","), ...first.rows.map((r) => r.map(quote).join(","))].join("\r\n");
    return { body: `\uFEFF${csv}`, filename: `${filename}.csv`, mime: "text/csv; charset=utf-8" };
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = "ChurchOS";
  wb.created = new Date();

  const sum = wb.addWorksheet("Summary");
  sum.addRow(["Metric", "Value"]);
  for (const row of summary) sum.addRow(row);
  sum.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sum.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F5BE0" } };
  sum.getColumn(1).width = 32;
  sum.getColumn(2).width = 60;
  sum.views = [{ state: "frozen", ySplit: 1 }];

  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    ws.addRow(s.headers);
    for (const row of s.rows.slice(0, 5000)) ws.addRow(row);
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F5BE0" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.headers.length } };
    for (let i = 0; i < s.headers.length; i++) {
      ws.getColumn(i + 1).width = Math.min(42, Math.max(14, s.headers[i].length + 4));
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  return { body: new Uint8Array(buffer), filename: `${filename}.xlsx`, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
}

export async function emailReport(
  user: SessionUser,
  input: { kind?: string; to?: string; weeks?: string; months?: string; days?: string },
  meta: { ip?: string; userAgent?: string },
) {
  const kind = assertKind(String(input.kind ?? ""));
  const to = String(input.to ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw badRequest("Enter a valid recipient email address.");
  const q = new URLSearchParams();
  if (input.weeks) q.set("weeks", input.weeks);
  if (input.months) q.set("months", input.months);
  if (input.days) q.set("days", input.days);

  const exported = await exportReport(user, kind, "xlsx", q);
  const result = await deliverEmail(
    user.orgId,
    to,
    `${LABELS[kind]} report — ChurchOS`,
    `Hello,\n\nAttached is the ${LABELS[kind]} report exported from ChurchOS.\n\nGenerated ${new Date().toLocaleString("en-GB")}.`,
    `<p>Hello,</p><p>Attached is the <strong>${LABELS[kind]}</strong> report exported from ChurchOS.</p><p>Generated ${new Date().toLocaleString("en-GB")}.</p>`,
    [{ filename: exported.filename, content: Buffer.from(exported.body as Uint8Array) }],
  );
  await audit({
    orgId: user.orgId,
    actor: user,
    action: result.ok ? "report.deliver" : "report.deliver.failed",
    entityType: "report",
    entityId: kind,
    after: { to, kind, ok: result.ok, error: result.error ?? null },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  if (!result.ok) {
    if (result.error === "not_configured") {
      throw badRequest("Email delivery isn't configured. Add SMTP in Administration → Integrations.");
    }
    throw badRequest(`The email could not be sent: ${result.error}`);
  }
  return { ok: true, to, filename: exported.filename };
}
