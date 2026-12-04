import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import { assertFeature } from "@/server/services/features";
import { attendanceReport, givingReport, newPeopleReport } from "@/server/services/reports";
import { reportPosition, reportFundBalances, reportActivities } from "@/server/services/accounting";
import { checklistFor } from "@/server/services/tenant/compliance";
import { money } from "@/server/services/giving";

function fmtDateS(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * Board Reporting — natural-language-triggered, permission-scoped board packs.
 *
 * RBAC CONTRACT (the reason this feature exists):
 *  • Data is gathered through the SAME permission-scoped service functions the
 *    normal UI uses, with the REQUESTER'S REAL SESSION — never a privileged
 *    system account. Asking nicely in natural language cannot escalate privilege.
 *  • Section-level gates mirror the UI: giving/accounting figures only appear
 *    if the requester already holds `giving.view.all` or `accounting.view`
 *    (aggregate-only — the report NEVER contains individual donor line-items,
 *    even for viewers who could normally see them elsewhere).
 *  • Every generation stores a frozen `snapshotJson` (reproducible/auditable)
 *    plus `scopeNotes` documenting exactly which sections were included and why.
 *  • The Shepherd AI tool is only in the LLM catalog for users holding
 *    `reports.board.generate` (standard filterToolsFor path) and re-checked in
 *    executeTool. Every generation is audited.
 */

export const BOARD_REPORT_TYPES = ["quarterly_trustee", "annual_agm", "financial_summary"] as const;
export type BoardReportType = (typeof BOARD_REPORT_TYPES)[number];

export const BOARD_SECTIONS = {
  membership: "Membership snapshot & growth",
  attendance: "Attendance trends",
  giving_summary: "Giving by fund (aggregate)",
  accounting_position: "Financial position & expenses",
  compliance: "Compliance status",
} as const;
export type BoardSection = keyof typeof BOARD_SECTIONS;

export function defaultSectionsFor(type: BoardReportType): BoardSection[] {
  switch (type) {
    case "quarterly_trustee":
      return ["membership", "attendance", "giving_summary", "accounting_position", "compliance"];
    case "annual_agm":
      return ["membership", "attendance", "giving_summary", "accounting_position", "compliance"];
    case "financial_summary":
      return ["giving_summary", "accounting_position"];
  }
}

async function ensureSystemTemplates(orgId: string) {
  const count = await db.reportTemplate.count({ where: { orgId, isActive: true } });
  if (count > 0) return;
  await db.reportTemplate.createMany({
    data: BOARD_REPORT_TYPES.map((type) => ({
      orgId,
      name:
        type === "quarterly_trustee" ? "Quarterly Trustee Report" :
        type === "annual_agm" ? "Annual AGM Report" : "Financial Summary",
      type,
      sectionsJson: JSON.stringify(defaultSectionsFor(type)),
    })),
  });
}

export async function listTemplates(user: SessionUser) {
  await ensureSystemTemplates(user.orgId);
  const templates = await db.reportTemplate.findMany({
    where: { OR: [{ orgId: user.orgId }, { orgId: null }], isActive: true },
    orderBy: [{ orgId: "asc" }, { name: "asc" }],
  });
  return {
    items: templates.map((t) => ({
      id: t.id,
      orgId: t.orgId,
      name: t.name,
      type: t.type as BoardReportType,
      sections: JSON.parse(t.sectionsJson) as BoardSection[],
      isSystem: t.orgId === null,
    })),
  };
}

export async function upsertTemplate(
  user: SessionUser,
  input: { id?: string; name?: string; type?: BoardReportType; sections?: BoardSection[] },
  meta: { ip?: string; userAgent?: string },
) {
  if (!can(user, "reports.templates.manage")) throw forbidden('Requires "reports.templates.manage" permission.');
  if (!input.name?.trim()) throw badRequest("Template name is required.");
  const type = (input.type && BOARD_REPORT_TYPES.includes(input.type) ? input.type : "custom") as BoardReportType;
  const sections = (input.sections ?? defaultSectionsFor(type)).filter((s) => s in BOARD_SECTIONS);
  if (input.id) {
    const existing = await db.reportTemplate.findFirst({ where: { id: input.id, orgId: user.orgId } });
    if (!existing) throw notFound("Template not found.");
    await db.reportTemplate.update({
      where: { id: input.id },
      data: { name: input.name.trim(), type, sectionsJson: JSON.stringify(sections) },
    });
  } else {
    await db.reportTemplate.create({
      data: { orgId: user.orgId, name: input.name.trim(), type, sectionsJson: JSON.stringify(sections), createdByMembershipId: user.membershipId },
    });
  }
  await audit({ orgId: user.orgId, actor: user, action: "report.template_save", entityType: "report_template", entityId: input.id ?? "new", after: { name: input.name, type, sections }, ip: meta.ip, userAgent: meta.userAgent });
  return listTemplates(user);
}

export interface BoardSnapshot {
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  orgName: string;
  requestedBy: string;
  sections: Partial<Record<BoardSection, unknown>>;
  scopeNotes: string[];
}

/**
 * Gather data through the requester's own session using existing scoped
 * services. Sections the requester cannot see through normal UI navigation
 * are EXCLUDED (never downsampled, never faked) and documented in scopeNotes.
 */
export async function gatherSnapshot(
  user: SessionUser,
  periodStart: Date,
  periodEnd: Date,
  sections: BoardSection[],
): Promise<BoardSnapshot> {
  const org = await db.organization.findUnique({
    where: { id: user.orgId },
    select: { name: true, settings: true, cacNumber: true, status: true, cacRegistrationDate: true, cacCertificateFileId: true, bankName: true, bankAccountNumberEnc: true, bankAccountName: true, ndpaAcknowledgedAt: true, trustees: { select: { idNumberEnc: true } } },
  });
  if (!org) throw notFound("Organization not found.");

  const snapshot: BoardSnapshot = {
    generatedAt: new Date().toISOString(),
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    orgName: org.name,
    requestedBy: user.name,
    sections: {},
    scopeNotes: [],
  };

  // People module — requires the same people.view the requester already has.
  if (sections.includes("membership")) {
    if (!can(user, "people.view")) {
      snapshot.scopeNotes.push("Membership: excluded — requester does not hold people.view.");
    } else {
      const [total, byStage, newPeople] = await Promise.all([
        db.person.count({ where: { orgId: user.orgId, status: "active" } }),
        db.person.groupBy({ by: ["lifecycleStage"], where: { orgId: user.orgId, status: "active" }, _count: { _all: true } }),
        newPeopleReport(user, Math.max(30, Math.round((periodEnd.getTime() - periodStart.getTime()) / 86400000))),
      ]);
      snapshot.sections.membership = {
        totalActive: total,
        byStage: byStage.map((s) => ({ stage: s.lifecycleStage, count: s._count._all })),
        newInPeriod: { count: newPeople.firstTime.length, guestsToIntegrating: newPeople.guestsToIntegrating },
      };
    }
  }

  // Attendance — same report the Reports module shows (reports.view).
  if (sections.includes("attendance")) {
    if (!can(user, "reports.view")) {
      snapshot.scopeNotes.push("Attendance: excluded — requester does not hold reports.view.");
    } else {
      const weeks = Math.min(26, Math.max(4, Math.round((periodEnd.getTime() - periodStart.getTime()) / (7 * 86400000))));
      snapshot.sections.attendance = await attendanceReport(user, weeks);
    }
  }

  // Giving (AGGREGATE ONLY — never line-items). Included only when the
  // requester already sees these aggregates through their normal access:
  // giving.view.all (finance/ledger view) or accounting.view (aggregate oversight).
  if (sections.includes("giving_summary")) {
    if (can(user, "giving.view.all") || can(user, "accounting.view")) {
      const months = Math.min(36, Math.max(3, Math.round((periodEnd.getTime() - periodStart.getTime()) / (30 * 86400000))));
      const [trend, funds] = await Promise.all([
        givingReport(user, months),
        reportFundBalances(user),
      ]);
      snapshot.sections.giving_summary = {
        trend: (trend as { series?: unknown }).series ?? trend,
        fundsBalance: (funds as { items?: unknown }).items ?? funds,
        note: "Aggregate figures only — the board report never contains individual donor records.",
      };
      snapshot.scopeNotes.push(
        can(user, "giving.view.all")
          ? "Giving: aggregate totals included (requester holds giving.view.all)."
          : "Giving: aggregate totals included via accounting aggregate access (requester does NOT hold giving.view.all — no individual records).",
      );
    } else {
      snapshot.scopeNotes.push("Giving: excluded — requester holds neither giving.view.all nor accounting.view.");
    }
  }

  // Accounting position/expenses — accounting.view (same as Accounting dashboard).
  if (sections.includes("accounting_position")) {
    if (!can(user, "accounting.view")) {
      snapshot.scopeNotes.push("Financial position: excluded — requester does not hold accounting.view.");
    } else {
      const [position, activities] = await Promise.all([
        reportPosition(user, periodEnd.toISOString().slice(0, 10)),
        reportActivities(user, periodStart.toISOString().slice(0, 10), periodEnd.toISOString().slice(0, 10)),
      ]);
      snapshot.sections.accounting_position = { position, activities };
    }
  }

  // Compliance — checklist booleans only (never decrypted identifiers).
  if (sections.includes("compliance")) {
    const checklist = checklistFor({
      cacNumber: org.cacNumber,
      cacRegistrationDate: org.cacRegistrationDate,
      cacCertificateFileId: org.cacCertificateFileId,
      bankName: org.bankName,
      bankAccountNumberEnc: org.bankAccountNumberEnc,
      bankAccountName: org.bankAccountName,
      ndpaAcknowledgedAt: org.ndpaAcknowledgedAt,
      trustees: org.trustees,
    });
    snapshot.sections.compliance = {
      items: checklist.items,
      allDone: checklist.allDone,
      orgStatus: org.status,
      note: "Completion status only — document identifiers are never included in board packs.",
    };
    snapshot.scopeNotes.push("Compliance: completion booleans only (no document identifiers).");
  }

  return snapshot;
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

/** "returning_guest" → "Returning Guest" — raw keys never appear in a board pack. */
function titleCase(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!s) return "Unspecified";
  return s
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function tableHtml(columns: string[], rows: (string | number)[][]): string {
  if (!rows.length) return `<p class="empty">No data was recorded for this period.</p>`;
  return `<table class="data-table"><thead><tr>${columns
    .map((c) => `<th>${esc(c)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

function kpiCard(label: string, value: string, note?: string): string {
  return `<div class="kpi"><p class="kpi-label">${esc(label)}</p><p class="kpi-value">${esc(value)}</p>${
    note ? `<p class="kpi-note">${esc(note)}</p>` : ""
  }</div>`;
}

function reportSection(number: number, title: string, subtitle: string, body: string): string {
  return `<section class="report-section">
    <div class="section-head">
      <span class="section-no">${String(number).padStart(2, "0")}</span>
      <div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div>
    </div>
    ${body}
  </section>`;
}

interface AttendanceRow {
  label?: string;
  week?: string;
  weekStart?: string;
  headcount?: number;
  checkedIn?: number;
  present?: number;
  uniqueAdults?: number;
  uniqueKids?: number;
}

/**
 * Render the frozen snapshot into a print-ready, letterhead-style board pack.
 * The document is intentionally self-contained (no external fonts or assets)
 * so the downloaded HTML prints identically on any machine.
 */
export function renderBoardReportHtml(snapshot: BoardSnapshot, templateName: string): string {
  const s = snapshot.sections;
  const parts: string[] = [];
  const summary: string[] = [];

  const membership = s.membership as
    | { totalActive: number; byStage: { stage: string; count: number }[]; newInPeriod: { count: number; guestsToIntegrating?: number } }
    | undefined;
  const attendance = s.attendance as
    | { series?: AttendanceRow[]; byCampusByService?: { name: string; avgHeadcount: number }[] }
    | undefined;
  const giving = s.giving_summary as
    | { trend?: { month?: string; totalCents?: number }[]; fundsBalance?: { fund?: string; name?: string; balanceCents?: number }[]; note?: string }
    | undefined;
  const accounting = s.accounting_position as
    | { position?: Record<string, unknown>; activities?: Record<string, unknown> }
    | undefined;
  const compliance = s.compliance as
    | { items: { label: string; done: boolean }[]; allDone: boolean; orgStatus: string; note?: string }
    | undefined;

  // ── 01 Membership ──────────────────────────────────────────────────────────
  if (membership) {
    const stages = (membership.byStage ?? []).map((b) => [titleCase(b.stage), b.count] as (string | number)[]);
    summary.push(
      kpiCard("Active people", String(membership.totalActive ?? 0), "on the membership roll"),
      kpiCard("New in period", String(membership.newInPeriod?.count ?? 0), "first-time guests recorded"),
    );
    parts.push(
      reportSection(
        1,
        "Membership",
        "Congregation size, lifecycle composition and growth during the reporting period.",
        `<div class="kpi-grid">
          ${kpiCard("Active people", String(membership.totalActive ?? 0), "current roll")}
          ${kpiCard("New in period", String(membership.newInPeriod?.count ?? 0), "first-time guests")}
          ${kpiCard("Integrated", String(membership.newInPeriod?.guestsToIntegrating ?? 0), "moved to attender or member")}
        </div>
        <p class="subhead">Lifecycle composition</p>
        ${tableHtml(["Lifecycle stage", "People"], stages)}`,
      ),
    );
  }

  // ── 02 Attendance ──────────────────────────────────────────────────────────
  const attendanceSeries = (attendance?.series ?? []).slice(-13);
  const headcounts = attendanceSeries.map((w) => w.headcount ?? w.present ?? 0);
  const avgHead = headcounts.length ? Math.round(headcounts.reduce((a, b) => a + b, 0) / headcounts.length) : 0;
  const peakHead = headcounts.length ? Math.max(...headcounts) : 0;
  if (attendance) {
    summary.push(kpiCard("Avg weekly headcount", String(avgHead), "across the reporting weeks"));
    parts.push(
      reportSection(
        parts.length + 1,
        "Attendance",
        "Weekly gathering headcount and kiosk check-in coverage (Monday–Sunday weeks).",
        `<div class="kpi-grid">
          ${kpiCard("Average week", String(avgHead), "people counted")}
          ${kpiCard("Peak week", String(peakHead), "highest weekly headcount")}
        </div>
        ${tableHtml(
          ["Week", "Headcount", "Checked in", "Adults", "Kids"],
          attendanceSeries.map((w) => [
            w.label ?? w.week ?? fmtDateS(w.weekStart ?? ""),
            w.headcount ?? w.present ?? 0,
            w.checkedIn ?? 0,
            w.uniqueAdults ?? 0,
            w.uniqueKids ?? 0,
          ]),
        )}
        ${
          attendance.byCampusByService?.length
            ? `<p class="subhead">Average by service</p>${tableHtml(
                ["Service", "Avg headcount"],
                attendance.byCampusByService.slice(-10).map((x) => [x.name, x.avgHeadcount]),
              )}`
            : ""
        }`,
      ),
    );
  }

  // ── 03 Giving ─────────────────────────────────────────────────────────────
  const givingTrend = (giving?.trend ?? []).slice(-12);
  const givingTotal = givingTrend.reduce((a, t) => a + (t.totalCents ?? 0), 0);
  if (giving) {
    summary.push(kpiCard("Giving in period", money(givingTotal), "aggregate posted gifts"));
    parts.push(
      reportSection(
        parts.length + 1,
        "Giving (aggregate)",
        "Posted contributions by month and closing fund balances. No individual donor records are included.",
        `<div class="kpi-grid">
          ${kpiCard("Given in period", money(givingTotal), "posted contributions")}
          ${kpiCard("Months reported", String(givingTrend.length), "with recorded giving")}
        </div>
        ${tableHtml(
          ["Month", "Total received"],
          givingTrend.map((t) => [t.month ?? "—", money(t.totalCents ?? 0)]),
        )}
        <p class="subhead">Closing fund balances</p>
        ${tableHtml(
          ["Fund", "Balance"],
          (giving.fundsBalance ?? []).map((f) => [f.name ?? f.fund ?? "—", money(f.balanceCents ?? 0)]),
        )}
        <p class="empty">${esc(giving.note ?? "")}</p>`,
      ),
    );
  }

  // ── 04 Financial position ──────────────────────────────────────────────────
  if (accounting) {
    type LedgerLine = { code?: string; name?: string; balanceCents?: number };
    const pos = (accounting.position ?? {}) as {
      assets?: LedgerLine[];
      liabilities?: LedgerLine[];
      netAssets?: LedgerLine[];
      totalAssetsCents?: number;
      totalLiabilitiesCents?: number;
      totalNetAssetsCents?: number;
      undesignatedSurplusCents?: number;
    };
    const accountRows = (lines: LedgerLine[] = []): (string | number)[][] =>
      lines.map((l) => [`${l.code ? `${l.code} · ` : ""}${l.name ?? "Account"}`, money(l.balanceCents ?? 0)]);
    const act = (accounting.activities ?? {}) as {
      revenue?: { fundName?: string; amountCents?: number }[];
      expenses?: { fundName?: string; amountCents?: number }[];
      totalRevenueCents?: number;
      totalExpenseCents?: number;
      netCents?: number;
    };
    parts.push(
      reportSection(
        parts.length + 1,
        "Financial position",
        "Balances as at the period end, followed by income and expenditure during the period.",
        `${tableHtml(["Item", "Amount"], [
          ["Total assets", money(pos.totalAssetsCents ?? 0)],
          ["Total liabilities", money(pos.totalLiabilitiesCents ?? 0)],
          ["Net assets", money(pos.totalNetAssetsCents ?? 0)],
        ])}
        ${pos.assets?.length ? `<p class="subhead">Asset accounts</p>${tableHtml(["Account", "Balance"], accountRows(pos.assets))}` : ""}
        ${pos.liabilities?.length ? `<p class="subhead">Liability accounts</p>${tableHtml(["Account", "Balance"], accountRows(pos.liabilities))}` : ""}
        ${pos.netAssets?.length ? `<p class="subhead">Net asset accounts</p>${tableHtml(["Account", "Balance"], accountRows(pos.netAssets))}` : ""}
        <p class="subhead">Revenue by fund</p>
        ${tableHtml(["Fund", "Amount"], (act.revenue ?? []).map((r) => [r.fundName ?? "—", money(r.amountCents ?? 0)]))}
        <p class="subhead">Expenditure by fund</p>
        ${tableHtml(["Fund", "Amount"], (act.expenses ?? []).map((r) => [r.fundName ?? "—", money(r.amountCents ?? 0)]))}
        <p class="subhead">Period totals</p>
        ${tableHtml(["Item", "Amount"], [
          ["Total revenue", money(act.totalRevenueCents ?? 0)],
          ["Total expenses", money(act.totalExpenseCents ?? 0)],
          ["Net surplus / (deficit)", money(act.netCents ?? 0)],
        ])}`,
      ),
    );
  }

  // ── 05 Compliance ─────────────────────────────────────────────────────────
  if (compliance) {
    const done = compliance.items.filter((i) => i.done).length;
    parts.push(
      reportSection(
        parts.length + 1,
        "Compliance",
        "Registration and governance readiness. Completion status only — no identifiers are reproduced.",
        `<div class="kpi-grid">
          ${kpiCard("Requirements met", `${done} / ${compliance.items.length}`, compliance.allDone ? "all checks complete" : "outstanding items remain")}
          ${kpiCard("Organisation status", titleCase(compliance.orgStatus), "current registration status")}
        </div>
        ${tableHtml(["Requirement", "Status"], compliance.items.map((i) => [i.label, i.done ? "Complete" : "Outstanding"]))}
        <p class="empty">${esc(compliance.note ?? "")}</p>`,
      ),
    );
  }

  const summaryHtml = summary.length
    ? `<div class="exec-summary"><h2>Executive summary</h2><div class="kpi-grid">${summary.join("")}</div></div>`
    : "";

  const scopeHtml = snapshot.scopeNotes.length
    ? `<div class="scope"><h3>Basis of preparation &amp; scope notes</h3><ul>${snapshot.scopeNotes
        .map((n) => `<li>${esc(n)}</li>`)
        .join("")}</ul></div>`
    : "";

  return `<!doctype html>
<html lang="en" data-board-report="2"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(templateName)} — ${esc(snapshot.orgName)}</title>
<style>
@page { size: A4; margin: 16mm 15mm; }
  :root { --navy:#15253f; --accent:#2f5be0; --ink:#1e293b; --muted:#64748b; --line:#e2e8f0; --soft:#f6f8fc; }
  * { box-sizing:border-box; }
  html, body { margin:0; padding:0; }
  body { font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:var(--ink); background:#eef1f6; font-size:13px; line-height:1.5; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  .sheet { max-width:210mm; min-height:297mm; margin:24px auto; padding:18mm 17mm 16mm; background:#fff; box-shadow:0 12px 40px rgba(15,23,42,.10); }
  .masthead { display:flex; justify-content:space-between; align-items:center; gap:12px; padding-bottom:14px; border-bottom:2px solid var(--navy); }
  .brand { display:flex; align-items:center; gap:10px; min-width:0; }
  .brand-mark { width:32px; height:32px; flex:none; border-radius:8px; background:var(--navy); color:#fff; display:flex; align-items:center; justify-content:center; font-size:14px; font-weight:700; }
  .brand b { display:block; font-size:13px; color:var(--navy); }
  .brand small { display:block; font-size:9px; letter-spacing:.18em; text-transform:uppercase; color:var(--muted); }
  .classification { flex:none; font-size:9px; letter-spacing:.14em; text-transform:uppercase; color:#b45309; background:#fffbeb; border:1px solid #fde68a; border-radius:999px; padding:5px 10px; }
  .cover { padding:34px 0 22px; }
  .eyebrow { margin:0 0 10px; font-size:10px; letter-spacing:.2em; text-transform:uppercase; font-weight:700; color:var(--accent); }
  h1 { margin:0; font-size:30px; line-height:1.15; letter-spacing:-.03em; color:var(--navy); }
  .subtitle { margin:10px 0 22px; font-size:12px; color:var(--muted); }
  .meta-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:1px; background:var(--line); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
  .meta-grid > div { background:#fff; padding:11px 14px; }
  .meta-grid span { display:block; font-size:9px; letter-spacing:.12em; text-transform:uppercase; color:var(--muted); }
  .meta-grid b { display:block; margin-top:3px; font-size:12px; font-weight:600; color:var(--ink); }
  .assurance { display:flex; gap:8px; margin-top:16px; padding:11px 14px; border:1px solid var(--line); border-radius:10px; background:var(--soft); font-size:10.5px; color:var(--muted); }
  .assurance strong { color:var(--ink); }
  .exec-summary { margin:24px 0 6px; }
  .exec-summary h2 { margin:0 0 10px; font-size:10px; letter-spacing:.16em; text-transform:uppercase; color:var(--muted); }
  .kpi-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:9px; }
  .kpi { border:1px solid var(--line); border-radius:10px; padding:11px 12px; background:#fff; }
  .kpi-label { margin:0; font-size:9px; letter-spacing:.1em; text-transform:uppercase; color:var(--muted); }
  .kpi-value { margin:5px 0 0; font-size:19px; font-weight:650; letter-spacing:-.02em; color:var(--navy); }
  .kpi-note { margin:3px 0 0; font-size:10px; color:var(--muted); }
  .report-section { margin-top:26px; break-inside:avoid-page; }
  .section-head { display:flex; gap:12px; align-items:baseline; padding-bottom:8px; margin-bottom:10px; border-bottom:1px solid var(--line); break-after:avoid; }
  .section-no { font-size:11px; font-weight:700; letter-spacing:.06em; color:var(--accent); }
  .section-head h2 { margin:0; font-size:16px; color:var(--navy); }
  .section-head p { margin:2px 0 0; font-size:11px; color:var(--muted); }
  .subhead { margin:14px 0 2px; font-size:10px; font-weight:700; letter-spacing:.1em; text-transform:uppercase; color:var(--muted); }
  .data-table { width:100%; border-collapse:collapse; margin:9px 0 14px; font-size:11.5px; break-inside:avoid; }
  .data-table th { text-align:left; padding:7px 9px; border-bottom:1px solid var(--line); font-size:9px; letter-spacing:.1em; text-transform:uppercase; color:var(--muted); }
  .data-table td { padding:7px 9px; border-bottom:1px solid #eef2f7; }
  .data-table tbody tr:nth-child(even) { background:var(--soft); }
  .data-table th:last-child, .data-table td:last-child { text-align:right; font-variant-numeric:tabular-nums; }
  .empty { color:var(--muted); font-size:10.5px; padding:2px 0; }
  .scope { margin-top:28px; padding:13px 16px; border-left:3px solid var(--accent); border-radius:0 10px 10px 0; background:var(--soft); }
  .scope h3 { margin:0 0 6px; font-size:10px; letter-spacing:.12em; text-transform:uppercase; color:var(--navy); }
  .scope ul { margin:0; padding-left:18px; font-size:10.5px; color:var(--muted); }
  .scope li + li { margin-top:4px; }
  .doc-footer { display:flex; justify-content:space-between; gap:12px; margin-top:30px; padding-top:11px; border-top:1px solid var(--line); font-size:9px; color:var(--muted); }
  @media (max-width:560px) {
    .sheet { margin:0; padding:20px 16px; box-shadow:none; }
    .kpi-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
    .meta-grid { grid-template-columns:1fr; }
    .classification { display:none; }
  }
  @media print {
    body { background:#fff; }
    .sheet { margin:0; padding:0; max-width:none; min-height:0; box-shadow:none; }
    .cover { padding-top:22px; }
    .kpi-grid, .report-section, .data-table { break-inside:avoid; }
  }
</style></head>
<body>
  <div class="sheet">
    <header class="masthead">
      <div class="brand">
        <span class="brand-mark" aria-hidden>${esc(String(snapshot.orgName ?? "C").charAt(0).toUpperCase())}</span>
        <span><b>${esc(snapshot.orgName)}</b><small>Board reporting</small></span>
      </div>
      <span class="classification">Confidential · Board use only</span>
    </header>

    <div class="cover">
      <p class="eyebrow">Board pack · Prepared for trustees and leadership</p>
      <h1>${esc(templateName)}</h1>
      <p class="subtitle">A frozen, aggregate-only view of the organisation for the reporting period.</p>
      <div class="meta-grid">
        <div><span>Reporting period</span><b>${fmtDateS(snapshot.periodStart)} – ${fmtDateS(snapshot.periodEnd)}</b></div>
        <div><span>Prepared for</span><b>${esc(snapshot.requestedBy)}</b></div>
        <div><span>Generated on</span><b>${fmtDateS(snapshot.generatedAt)}</b></div>
        <div><span>Basis of preparation</span><b>Aggregate only · auditable snapshot</b></div>
      </div>
      <div class="assurance">
        <strong>Assurance.</strong>
        <span>Figures are drawn from the same permission-checked services used in ChurchOS and were frozen at generation time. This is an AI-assisted draft — review it before circulation. Individual donor and member records are never included.</span>
      </div>
    </div>

    ${summaryHtml}
    ${parts.join("\n")}
    ${scopeHtml}

    <footer class="doc-footer">
      <span>ChurchOS Board Reporting · ${esc(templateName)}</span>
      <span>No individual records · Snapshot frozen ${fmtDateS(snapshot.generatedAt)}</span>
    </footer>
  </div>
</body></html>`;
}

/**
 * Older generations stored a plain-text version of the document. Re-render
 * those from their frozen snapshot on read so previously issued board packs
 * also pick up the current house style, without changing the underlying data.
 */
function currentBoardHtml(row: {
  htmlSnapshot: string | null;
  snapshotJson: string | null;
  templateType: string;
}): string | null {
  const stored = row.htmlSnapshot;
  if (stored && stored.includes('data-board-report="2"')) return stored;
  if (!row.snapshotJson) return stored;
  try {
    const snapshot = JSON.parse(row.snapshotJson) as BoardSnapshot;
    const name =
      row.templateType === "quarterly_trustee" ? "Quarterly Trustee Report"
      : row.templateType === "annual_agm" ? "Annual AGM Report"
      : row.templateType === "financial_summary" ? "Financial Summary"
      : row.templateType;
    return renderBoardReportHtml(snapshot, name);
  } catch {
    return stored;
  }
}

export async function generateBoardReport(
  user: SessionUser,
  input: { templateType?: BoardReportType; templateId?: string; periodStart: string; periodEnd: string; sections?: BoardSection[]; source?: "chat" | "screen" },
  meta: { ip?: string; userAgent?: string },
) {
  if (!can(user, "reports.board.generate")) throw forbidden('Requires "reports.board.generate" permission.');
  await assertFeature(user.orgId, "featureBoardReports");
  if (!can(user, "reports.view") && !can(user, "accounting.view")) {
    throw forbidden("Board reporting also requires reports.view or accounting.view to gather any data.");
  }

  const periodStart = new Date(input.periodStart);
  const periodEnd = new Date(input.periodEnd);
  if (isNaN(periodStart.getTime()) || isNaN(periodEnd.getTime())) throw badRequest("Invalid period dates.");
  if (periodEnd <= periodStart) throw badRequest("Period end must be after period start.");

  let templateName = "Board Report";
  let templateId: string | null = null;
  let sections: BoardSection[] = defaultSectionsFor("quarterly_trustee");
  if (input.templateId) {
    await ensureSystemTemplates(user.orgId);
    const t = await db.reportTemplate.findFirst({ where: { id: input.templateId, OR: [{ orgId: user.orgId }, { orgId: null }] } });
    if (!t) throw notFound("Template not found.");
    templateName = t.name;
    templateId = t.id;
    sections = JSON.parse(t.sectionsJson) as BoardSection[];
  } else if (input.templateType && BOARD_REPORT_TYPES.includes(input.templateType)) {
    await ensureSystemTemplates(user.orgId);
    const t = await db.reportTemplate.findFirst({ where: { orgId: user.orgId, type: input.templateType, isActive: true } });
    templateName = t?.name ?? input.templateType;
    templateId = t?.id ?? null;
    sections = t ? (JSON.parse(t.sectionsJson) as BoardSection[]) : defaultSectionsFor(input.templateType);
  }
  if (input.sections?.length) {
    // Section toggles only narrow the template (never widen beyond permission scope —
    // gatherSnapshot re-checks every section anyway).
    const allowed = new Set(sections);
    sections = sections.filter((s) => input.sections!.includes(s));
    if (sections.length === 0) sections = [...allowed];
  }

  const gen = await db.reportGeneration.create({
    data: {
      orgId: user.orgId,
      templateId,
      templateType: input.templateType ?? templateName,
      requestedByMembershipId: user.membershipId,
      requestedByName: user.name,
      periodStart,
      periodEnd,
      status: "generating",
    },
  });

  try {
    const snapshot = await gatherSnapshot(user, periodStart, periodEnd, sections);
    const html = renderBoardReportHtml(snapshot, templateName);
    await db.reportGeneration.update({
      where: { id: gen.id },
      data: { status: "ready", snapshotJson: JSON.stringify(snapshot), htmlSnapshot: html, generatedAt: new Date() },
    });
    await audit({
      orgId: user.orgId, actor: user, action: "report.board_generate", entityType: "report_generation", entityId: gen.id,
      after: { templateType: input.templateType ?? templateName, periodStart: input.periodStart, periodEnd: input.periodEnd, sections, scopeNotes: snapshot.scopeNotes, source: input.source ?? "screen" },
      ip: meta.ip, userAgent: meta.userAgent,
    });
    return {
      id: gen.id,
      status: "ready" as const,
      templateName,
      sections: Object.keys(snapshot.sections),
      scopeNotes: snapshot.scopeNotes,
      downloadUrl: `/api/v1/reports/board/${gen.id}/download`,
    };
  } catch (err) {
    await db.reportGeneration.update({ where: { id: gen.id }, data: { status: "failed" } }).catch(() => {});
    throw err;
  }
}

export async function listBoardReports(user: SessionUser) {
  if (!can(user, "reports.board.view") && !can(user, "reports.board.generate")) {
    throw forbidden('Requires "reports.board.view" permission.');
  }
  const items = await db.reportGeneration.findMany({
    where: { orgId: user.orgId },
    orderBy: { periodStart: "desc" },
    take: 50,
  });
  return {
    items: items.map((r) => ({
      id: r.id,
      templateType: r.templateType,
      requestedByName: r.requestedByName,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      status: r.status,
      generatedAt: r.generatedAt,
      downloadUrl: r.status === "ready" ? `/api/v1/reports/board/${r.id}/download` : null,
    })),
  };
}

export async function getBoardReport(user: SessionUser, id: string) {
  if (!can(user, "reports.board.view") && !can(user, "reports.board.generate")) {
    throw forbidden('Requires "reports.board.view" permission.');
  }
  const r = await db.reportGeneration.findFirst({ where: { id, orgId: user.orgId } });
  if (!r) throw notFound("Report not found.");
  return {
    id: r.id,
    templateType: r.templateType,
    requestedByName: r.requestedByName,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    status: r.status,
    generatedAt: r.generatedAt,
    snapshot: r.snapshotJson ? JSON.parse(r.snapshotJson) : null,
    html: currentBoardHtml(r),
  };
}

/** Serves the frozen HTML (print → PDF by the browser, same pattern as giving statements). */
export async function downloadBoardReport(user: SessionUser, id: string) {
  const r = await db.reportGeneration.findFirst({ where: { id, orgId: user.orgId } });
  if (!r) throw notFound("Report not found.");
  if (!can(user, "reports.board.view") && !can(user, "reports.board.generate")) {
    throw forbidden('Requires "reports.board.view" permission.');
  }
  if (r.status !== "ready") throw notFound("Report is not ready.");
  const html = currentBoardHtml(r);
  if (!html) throw notFound("Report is not ready.");
  return html;
}
