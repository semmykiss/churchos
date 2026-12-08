import { db } from "@/server/db";
import { can, canAny, canSeeAggregateGiving, moduleLevel, type ModuleKey, type SessionUser } from "@/server/permissions";
import { badRequest, notFound } from "@/server/http";
import { money, scopeGivingQuery } from "@/server/services/giving";
import { getPersonDetail, listPeople } from "@/server/services/people";
import { listCases, createCase } from "@/server/services/care";
import { reportActivities, reportPosition, reportFundBalances, reportGivingBreakdown, listBills } from "@/server/services/accounting";
import { attendanceReport, givingReport, thisWeekReport, groupsReport, newPeopleReport } from "@/server/services/reports";
import { getAsset, listAssets, listBookings } from "@/server/services/assets";
import { getEventDetail, listEvents, listServices } from "@/server/services/events";
import { getRegistrationOverview, listRegistrations } from "@/server/services/event-registration";
import { listSessions, staffRoster } from "@/server/services/checkin";
import { listMessages as listCommsMessages, previewSegment, listConsent } from "@/server/services/comms";
import { campaignStats } from "@/server/services/campaigns";
import { listConversations as listWaConversations } from "@/server/services/whatsapp/core";
import { listBroadcasts } from "@/server/services/whatsapp/broadcasts";
import { listDocuments } from "@/server/services/documents";
import { board as pipelineBoard, listTasks as listPipelineTasks, needsAttention as pipelineNeedsAttention } from "@/server/services/pipeline";
import { getMeetingDetail, listMeetings } from "@/server/services/meetings";
import { listWorkflowRuns, listWorkflows } from "@/server/services/workflows";
import { getPortalMe } from "@/server/services/portal";
import { listCelebrations } from "@/server/services/celebration";
import { getBudgets, listAccounts as listGlAccounts, listVendors, reportCashFlow, reportTrialBalance } from "@/server/services/accounting";
import { listBatches as listGivingBatches, listFunds, listPledges } from "@/server/services/giving";
import { getCase } from "@/server/services/care";
import { suggestFollowUps } from "@/server/services/followups";
import { calendarRange } from "@/server/services/calendar";
import { globalSearch } from "@/server/services/search";
import * as rota from "@/server/services/rota";
import { listPlans as listVolunteerPlans, listVolunteerRoles, volunteerHealth } from "@/server/services/volunteers";
import { lookup } from "@/server/services/ai/bible";
import * as risk from "@/server/services/risk";
import * as boardreport from "@/server/services/boardreport";
import * as sermon from "@/server/services/sermon";

/**
 * Shepherd AI — tool registry (backend only). THE GOLDEN RULE:
 * the model never receives database access and never sees unscoped data.
 * Every tool is a thin wrapper around an EXISTING, ALREADY-SCOPED service
 * function; the same permission rule is re-validated inside the handler
 * (defense-in-depth) and every execution is written to ai_tool_audit_log.
 *
 * The set of tools exposed to the LLM is filtered per user BEFORE the model
 * sees the catalog (filterToolsFor) — a member's schema never contains
 * getGivingSummary at all, so the model cannot even ask for it.
 *
 * STRICT MATRIX OBEDIENCE: every data tool additionally declares the module
 * (or modules) whose access-matrix level must be ON for the caller. Permission
 * keys can also arrive from legacy extras — the module matrix is the ceiling:
 * if the user's effective matrix has the module OFF, the tool is absent from
 * the schema AND rejected at execution time (and audited as denied).
 */

export interface AiToolContext {
  user: SessionUser;
  conversationId: string;
  ip?: string | null;
  userAgent?: string | null;
}

/** Structured card the chat UI renders inline (money pre-formatted in ₦). */
export interface AiReportCard {
  kind: "giving_summary" | "fund_balances" | "financial_report" | "attendance" | "events" | "schedule" | "care_cases" | "bills" | "profile" | "risk_flag" | "board_report" | "sermon_draft" | "serving" | "table";
  title: string;
  subtitle?: string;
  stats?: { label: string; value: string }[];
  table?: { columns: string[]; rows: (string | number)[][] };
  /** Raw rows for CSV export (money as naira decimals, not display strings). */
  csv?: { name: string; columns: string[]; rows: (string | number)[][] };
  /** When the underlying data was actually read — set by executeTool on every run. */
  fetchedAt?: string;
}

export interface AiToolResult {
  ok: boolean;
  denied?: boolean;
  /** Compact factual summary the LLM grounds its answer in. */
  forModel: string;
  card?: AiReportCard;
  rows?: number;
}

export interface AiToolDef {
  name: string;
  label: string; // short human label for the transparency chip
  description: string; // shown to the LLM in the catalog
  argsSpec: string; // argument spec shown to the LLM
  /** Required permissions — the tool exists in the LLM schema only if the caller passes. */
  anyOf?: string[];
  /** Module(s) whose access-matrix level must be ≥1 — strict matrix ceiling.
   * Multiple entries = ANY of them being ON unlocks the tool (paired with anyOf).
   * Omit for self-scoped / universal tools (own profile, bible, own schedule). */
  module?: ModuleKey | ModuleKey[];
  run: (args: Record<string, unknown>, ctx: AiToolContext) => Promise<AiToolResult>;
}

const fmtN = (n: number | null | undefined) => money(n ?? 0);
const dayStr = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const startOfYear = (d = new Date()) => new Date(d.getFullYear(), 0, 1);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

/** server-side permission re-check used by every handler (defense-in-depth) */
function assertPerm(ctx: AiToolContext, anyOf: string[] | undefined): boolean {
  if (!anyOf?.length) return true;
  return canAny(ctx.user, anyOf);
}

/** Access-matrix ceiling (defense-in-depth #2) — the module must be ON in the
 * user's EFFECTIVE matrix even when a legacy extra grants the permission key. */
function matrixAllows(user: SessionUser, module: AiToolDef["module"]): boolean {
  if (!module) return true;
  const mods = Array.isArray(module) ? module : [module];
  return mods.some((m) => moduleLevel(user, m) >= 1);
}

/**
 * Shepherd holds people-directory lookups to a stricter bar than a plain
 * people.view nav permission: only staff (people.edit) may ask about another
 * member. Everyone else gets their own record only — opt-in directory privacy
 * in the People module does not become an AI data-export permission.
 */
function canLookUpOtherPeople(user: SessionUser): boolean {
  return can(user, "people.edit");
}

function deniedResult(toolName: string): AiToolResult {
  return {
    ok: false,
    denied: true,
    rows: 0,
    forModel: `ACCESS DENIED: the current user does not have the permission required for ${toolName}. Tell the user kindly that this information is outside their access. Never reveal what data would have been returned.`,
  };
}

// ── helpers to build giving summaries (reuse the module's scoping rule) ──────

interface GivingAgg {
  totalCents: number;
  ytdCents: number;
  count: number;
  byFund: { name: string; amountCents: number }[];
  recent: { date: string; amountCents: number; method: string; status: string; funds: string[] }[];
}

async function givingAggregate(orgId: string, whereBase: Record<string, unknown>, opts: { recentTake?: number } = {}): Promise<GivingAgg> {
  const where = { ...whereBase, status: "posted" };
  const [donations, reversalTargets] = await Promise.all([
    // No `take`: all-time and YTD totals must include EVERY posted gift,
    // otherwise "live" totals silently truncate at the newest 400 records.
    db.donation.findMany({ where, orderBy: { receivedOn: "desc" }, include: { splits: { include: { fund: true } } } }),
    db.donation.findMany({ where: { orgId, reversalOfId: { not: null } }, select: { reversalOfId: true } }),
  ]);
  const reversed = new Set(reversalTargets.map((r) => r.reversalOfId));
  const gifts = donations.filter((d) => !reversed.has(d.id));
  const ytdStart = startOfYear();
  const fundTotals = new Map<string, number>();
  let total = 0;
  let ytd = 0;
  for (const d of gifts) {
    total += d.amountCents;
    if (d.receivedOn >= ytdStart) ytd += d.amountCents;
    for (const s of d.splits) fundTotals.set(s.fund.name, (fundTotals.get(s.fund.name) ?? 0) + s.amountCents);
  }
  return {
    totalCents: total,
    ytdCents: ytd,
    count: gifts.length,
    byFund: [...fundTotals.entries()].map(([name, amountCents]) => ({ name, amountCents })).sort((a, b) => b.amountCents - a.amountCents),
    recent: gifts.slice(0, opts.recentTake ?? 8).map((d) => ({
      date: ymd(d.receivedOn),
      amountCents: d.amountCents,
      method: d.method,
      status: d.status,
      funds: d.splits.map((s) => `${s.fund.name}: ${money(s.amountCents)}`),
    })),
  };
}

function givingCard(title: string, subtitle: string, agg: GivingAgg, personLabel?: string): AiReportCard {
  return {
    kind: "giving_summary",
    title,
    subtitle,
    stats: [
      { label: personLabel ? `${personLabel} — YTD` : "YTD total", value: fmtN(agg.ytdCents) },
      { label: "All-time", value: fmtN(agg.totalCents) },
      { label: "Gifts", value: String(agg.count) },
    ],
    table: {
      columns: ["Date", "Amount", "Method", "Funds"],
      rows: agg.recent.map((g) => [g.date, fmtN(g.amountCents), g.method, g.funds.join(", ") || "—"]),
    },
    csv: {
      name: "giving-summary",
      columns: ["Date", "Amount (NGN)", "Method", "Status", "Funds"],
      rows: agg.recent.map((g) => [g.date, (g.amountCents / 100).toFixed(2), g.method, g.status, g.funds.join("; ")]),
    },
  };
}

// ── the tool catalog ─────────────────────────────────────────────────────────

export const AI_TOOLS: AiToolDef[] = [
  {
    name: "getMyProfile",
    label: "Your profile",
    description: "The current user's own profile: name, lifecycle stage, household, groups, tags.",
    argsSpec: "{} — no arguments",
    run: async (_args, ctx) => {
      if (!ctx.user.personId) {
        return { ok: true, rows: 0, forModel: "The user has no linked person record in the directory." };
      }
      const detail = await getPersonDetail(ctx.user, ctx.user.personId);
      const p = detail.person;
      const card: AiReportCard = {
        kind: "profile",
        title: `${p.firstName} ${p.lastName}`,
        subtitle: [p.lifecycleStage, detail.household?.name].filter(Boolean).join(" · "),
        table: detail.groups.length
          ? { columns: ["Group", "Role"], rows: detail.groups.map((g) => [g.name, g.role]) }
          : undefined,
      };
      return {
        ok: true,
        rows: 1,
        card,
        forModel: `User's profile: ${p.firstName} ${p.lastName}${p.preferredName ? ` (prefers ${p.preferredName})` : ""}, stage "${p.lifecycleStage}", membership "${p.membershipStatus}". Household: ${detail.household?.name ?? "none"}. Groups: ${detail.groups.map((g) => `${g.name} (${g.role})`).join(", ") || "none"}.`,
      };
    },
  },
  {
    name: "getPersonProfile",
    label: "Person profile",
    description: "Look up a person's directory profile (what the People module shows this viewer). Giving/care sections follow the viewer's permissions automatically.",
    argsSpec: '{ "personId": "<id>" } — required',
    anyOf: ["people.view"],
    module: "people",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["people.view"])) return deniedResult("getPersonProfile");
      const personId = String(args.personId ?? "").trim();
      if (!personId) throw badRequest("personId is required.");
      // Directory detail about another member is a staff capability in
      // Shepherd, even when the People nav is merely READ for this role.
      if (personId !== ctx.user.personId && !canLookUpOtherPeople(ctx.user)) return deniedResult("getPersonProfile");
      const detail = await getPersonDetail(ctx.user, personId);
      const p = detail.person;
      // data minimization: only directory-level fields enter model context
      return {
        ok: true,
        rows: 1,
        card: {
          kind: "profile",
          title: `${p.firstName} ${p.lastName}`,
          subtitle: [p.lifecycleStage, detail.household?.name].filter(Boolean).join(" · "),
          table: detail.groups.length ? { columns: ["Group", "Role"], rows: detail.groups.map((g) => [g.name, g.role]) } : undefined,
        },
        forModel: `Person: ${p.firstName} ${p.lastName}, stage "${p.lifecycleStage}", membership "${p.membershipStatus}". Household: ${detail.household?.name ?? "none"} (${detail.household?.members.map((m) => `${m.name} — ${m.role}`).join(", ") ?? "no members"}). Groups: ${detail.groups.map((g) => `${g.name} (${g.role})`).join(", ") || "none"}. Giving visible to this viewer: ${detail.giving.visible ? `yes — total ${money(detail.giving.total ?? 0)}` : "no (hidden by permissions)"}.`,
      };
    },
  },
  {
    name: "searchPeople",
    label: "Find people",
    description:
      "Search the church directory by name, email or phone fragment (e.g. \"Aisha\", \"0803…\", \"aisha@…\"). Staff roles see matches with contact fields masked per privacy; non-staff roles can only find their own record. Chain to getPersonProfile for deeper info (staff only).",
    argsSpec: '{ "query": "<name / email / phone fragment>" } — required, min 2 chars',
    anyOf: ["people.view"],
    module: "people",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["people.view"])) return deniedResult("searchPeople");
      const query = String(args.query ?? "").trim();
      if (query.length < 2) throw badRequest("query must be at least 2 characters.");
      // listPeople applies the tiered-contact serializer. Non-staff callers
      // never receive another person's row at all, not even an opted-in one.
      const res = await listPeople(ctx.user, { search: query, pageSize: 6, page: 1 });
      const staff = canLookUpOtherPeople(ctx.user);
      const items = staff ? res.items : res.items.filter((p) => p.id === ctx.user.personId);
      if (!staff) {
        return {
          ok: items.length > 0,
          rows: items.length,
          forModel: items.length
            ? "Directory search is limited to your own record with your current access."
            : "No directory record is available to you for that search. Other people's details are outside your access — do not speculate or reconstruct them.",
        };
      }
      if (items.length === 0) {
        return { ok: true, rows: 0, forModel: `No person in the directory matches "${query}".` };
      }
      const masked = items.filter((p) => p.phone === null && p.email === null).length;
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: `People matching “${query}”`,
          table: {
            columns: ["Name", "Stage", "Phone", "Email"],
            rows: items.map((p) => [
              [p.firstName, p.lastName].filter(Boolean).join(" ") + (p.preferredName && p.preferredName !== p.firstName ? ` (${p.preferredName})` : ""),
              p.lifecycleStage ?? "—",
              p.phoneDisplay ?? p.phone ?? "hidden",
              p.email ?? "hidden",
            ]),
          },
        },
        forModel:
          `Directory search for "${query}" — ${items.length} match(es) (of ${res.total} total):\n` +
          items
            .map(
              (p) =>
                `• ${p.firstName} ${p.lastName}${p.preferredName && p.preferredName !== p.firstName ? ` (${p.preferredName})` : ""} — personId ${p.id}; stage "${p.lifecycleStage ?? "—"}"; phone ${p.phoneDisplay ?? p.phone ?? "HIDDEN for this viewer"}; email ${p.email ?? "HIDDEN for this viewer"}`,
            )
            .join("\n") +
          `\n${masked ? "Some contact details are masked by privacy settings — never guess or reconstruct them." : ""} Use getPersonProfile with a personId for deeper detail.`,
      };
    },
  },
  {
    name: "getMyGivingSummary",
    label: "Your giving",
    description: "The current user's OWN giving history and totals (YTD, all-time, by fund, recent gifts). Always scoped to self — a personId argument is ignored by design.",
    argsSpec: '{ "personId": "IGNORED" } — the server forces this tool to the signed-in user',
    anyOf: ["giving.view.own"],
    module: "giving",
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["giving.view.own"])) return deniedResult("getMyGivingSummary");
      if (!ctx.user.personId) return { ok: true, rows: 0, forModel: "The user has no linked person record, so no giving history exists." };
      // hard scope: personId forced to self, mirroring scopeGivingQuery's rule
      const agg = await givingAggregate(ctx.user.orgId, scopeGivingQuery(ctx.user, { orgId: ctx.user.orgId, personId: ctx.user.personId }));
      return {
        ok: true,
        rows: agg.count,
        card: givingCard("My giving", `YTD ${new Date().getFullYear()} · posted gifts`, agg),
        forModel: `The user's own giving — YTD ${new Date().getFullYear()}: ${money(agg.ytdCents)}; all-time: ${money(agg.totalCents)} across ${agg.count} posted gifts. By fund: ${agg.byFund.map((f) => `${f.name} ${money(f.amountCents)}`).join(", ") || "none"}. Recent: ${agg.recent.map((g) => `${g.date} ${money(g.amountCents)} (${g.funds.join(", ") || "unassigned"})`).join("; ") || "none"}.`,
      };
    },
  },
  {
    name: "getGivingSummary",
    label: "Giving records",
    description: "Church-wide giving totals for a date range, or an individual's giving when personId is provided. Requires viewing everyone's giving records.",
    argsSpec: '{ "personId"?: "<id>", "from"?: "YYYY-MM-DD", "to"?: "YYYY-MM-DD" }',
    anyOf: ["giving.view.all"],
    module: "giving",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["giving.view.all"])) return deniedResult("getGivingSummary");
      const personId = typeof args.personId === "string" && args.personId.trim() ? args.personId.trim() : null;
      if (personId) {
        const person = await db.person.findFirst({ where: { id: personId, orgId: ctx.user.orgId, deletedAt: null } });
        if (!person) throw notFound("Person not found.");
        const agg = await givingAggregate(ctx.user.orgId, { orgId: ctx.user.orgId, personId });
        const name = `${person.firstName} ${person.lastName}`;
        return {
          ok: true,
          rows: agg.count,
          card: givingCard(`${name}'s giving`, "Posted gifts · all time", agg, name),
          forModel: `Giving for ${name} — YTD: ${money(agg.ytdCents)}; all-time: ${money(agg.totalCents)} across ${agg.count} gifts. By fund: ${agg.byFund.map((f) => `${f.name} ${money(f.amountCents)}`).join(", ") || "none"}. Recent: ${agg.recent.map((g) => `${g.date} ${money(g.amountCents)}`).join("; ") || "none"}.`,
        };
      }
      const year = new Date().getFullYear();
      const from = typeof args.from === "string" && args.from ? args.from : `${year}-01-01`;
      const to = typeof args.to === "string" && args.to ? args.to : ymd(addDays(new Date(), 1));
      const agg = await givingAggregate(ctx.user.orgId, { orgId: ctx.user.orgId, receivedOn: { gte: new Date(from), lte: new Date(`${to}T23:59:59`) } });
      const byMethod = new Map<string, number>();
      const all = await db.donation.findMany({ where: { orgId: ctx.user.orgId, status: "posted", receivedOn: { gte: new Date(from), lte: new Date(`${to}T23:59:59`) } }, select: { method: true, amountCents: true } });
      for (const d of all) byMethod.set(d.method, (byMethod.get(d.method) ?? 0) + d.amountCents);
      return {
        ok: true,
        rows: agg.count,
        card: givingCard("Church giving", `${dayStr(from)} – ${dayStr(to)} · all donors`, agg),
        forModel: `Church-wide giving ${from} to ${to}: total ${money(agg.totalCents)} across ${agg.count} posted gifts. By fund: ${agg.byFund.map((f) => `${f.name} ${money(f.amountCents)}`).join(", ") || "none"}. By method: ${[...byMethod.entries()].map(([m, c]) => `${m} ${money(c)}`).join(", ") || "none"}.`,
      };
    },
  },
  {
    name: "getFundBalances",
    label: "Fund balances",
    description: "Net balance per fund (revenue minus expenses charged to the fund), all-time as of today.",
    argsSpec: '{} — no arguments',
    anyOf: ["giving.view.all", "accounting.view"],
    module: ["giving", "accounting"],
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["giving.view.all", "accounting.view"])) return deniedResult("getFundBalances");
      const rep = await reportFundBalances(ctx.user);
      const rows = rep.items.map((b) => ({ name: b.name, type: b.type, revenueCents: b.revenueCents, expenseCents: b.expenseCents, balanceCents: b.balanceCents }));
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "fund_balances",
          title: "Fund balances",
          subtitle: `As of ${dayStr(rep.asOf)} · net = revenue − expenses`,
          table: { columns: ["Fund", "Received", "Spent", "Balance"], rows: rows.map((r) => [r.name, fmtN(r.revenueCents), fmtN(r.expenseCents), fmtN(r.balanceCents)]) },
          csv: { name: "fund-balances", columns: ["Fund", "Type", "Received (NGN)", "Spent (NGN)", "Balance (NGN)"], rows: rows.map((r) => [r.name, r.type, (r.revenueCents / 100).toFixed(2), (r.expenseCents / 100).toFixed(2), (r.balanceCents / 100).toFixed(2)]) },
        },
        forModel: `Fund balances as of ${dayStr(rep.asOf)}: ${rows.map((r) => `${r.name} balance ${money(r.balanceCents)} (received ${money(r.revenueCents)}, spent ${money(r.expenseCents)})`).join("; ") || "no fund activity yet"}.`,
      };
    },
  },
  {
    name: "generateFinancialReport",
    label: "Financial report",
    description: "Generate a structured financial report. reportType one of: statement_of_activities, statement_of_financial_position, fund_balances, giving_breakdown.",
    argsSpec: '{ "reportType": "statement_of_activities|statement_of_financial_position|fund_balances|giving_breakdown", "from"?: "YYYY-MM-DD", "to"?: "YYYY-MM-DD" }',
    anyOf: ["accounting.view"],
    module: "accounting",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["accounting.view"])) return deniedResult("generateFinancialReport");
      const type = String(args.reportType ?? "").trim();
      const from = typeof args.from === "string" && args.from ? args.from : undefined;
      const to = typeof args.to === "string" && args.to ? args.to : undefined;
      if (type === "statement_of_activities") {
        const rep = await reportActivities(ctx.user, from, to);
        const subtitle = `${dayStr(rep.range.from)} – ${dayStr(rep.range.to)}`;
        return {
          ok: true,
          rows: rep.revenue.length + rep.expenses.length,
          card: {
            kind: "financial_report",
            title: "Statement of Activities",
            subtitle,
            stats: [
              { label: "Total income", value: fmtN(rep.totalRevenueCents) },
              { label: "Total expense", value: fmtN(rep.totalExpenseCents) },
              { label: "Net", value: fmtN(rep.netCents) },
            ],
            table: {
              columns: ["Fund", "Income", "Expense"],
              rows: [...rep.revenue.map((r) => [r.fundName, fmtN(r.amountCents), "—"] as (string | number)[]), ...rep.expenses.map((e) => [e.fundName, "—", fmtN(e.amountCents)] as (string | number)[])],
            },
            csv: {
              name: "statement-of-activities",
              columns: ["Fund", "Income (NGN)", "Expense (NGN)"],
              rows: [...rep.revenue.map((r) => [r.fundName, (r.amountCents / 100).toFixed(2), ""] as (string | number)[]), ...rep.expenses.map((e) => [e.fundName, "", (e.amountCents / 100).toFixed(2)] as (string | number)[])],
            },
          },
          forModel: `Statement of Activities ${subtitle}: total income ${money(rep.totalRevenueCents)}, total expense ${money(rep.totalExpenseCents)}, net ${money(rep.netCents)}. Income by fund: ${rep.revenue.map((r) => `${r.fundName} ${money(r.amountCents)}`).join(", ") || "none"}. Expenses by fund: ${rep.expenses.map((e) => `${e.fundName} ${money(e.amountCents)}`).join(", ") || "none"}. Program/admin/fundraising split: ${money(rep.byFunctional.program)}/${money(rep.byFunctional.admin)}/${money(rep.byFunctional.fundraising)}.`,
        };
      }
      if (type === "statement_of_financial_position") {
        const rep = await reportPosition(ctx.user);
        const subtitle = `As of ${dayStr(rep.asOf)}`;
        return {
          ok: true,
          rows: rep.assets.length + rep.liabilities.length + rep.netAssets.length,
          card: {
            kind: "financial_report",
            title: "Statement of Financial Position",
            subtitle,
            stats: [
              { label: "Assets", value: fmtN(rep.totalAssetsCents) },
              { label: "Liabilities", value: fmtN(rep.totalLiabilitiesCents) },
              { label: "Net assets", value: fmtN(rep.totalNetAssetsCents) },
            ],
            table: {
              columns: ["Account", "Class", "Balance"],
              rows: [
                ...rep.assets.map((a) => [a.name, "Asset", fmtN(a.balanceCents)] as (string | number)[]),
                ...rep.liabilities.map((l) => [l.name, "Liability", fmtN(l.balanceCents)] as (string | number)[]),
                ...rep.netAssets.map((n) => [n.name, `Net asset (${n.restriction})`, fmtN(n.balanceCents)] as (string | number)[]),
              ],
            },
            csv: { name: "statement-of-position", columns: ["Account", "Class", "Balance (NGN)"], rows: [...rep.assets.map((a) => [a.name, "asset", (a.balanceCents / 100).toFixed(2)]), ...rep.liabilities.map((l) => [l.name, "liability", (l.balanceCents / 100).toFixed(2)]), ...rep.netAssets.map((n) => [n.name, `net_asset ${n.restriction}`, (n.balanceCents / 100).toFixed(2)])] },
          },
          forModel: `Financial position as of ${subtitle}: assets ${money(rep.totalAssetsCents)}, liabilities ${money(rep.totalLiabilitiesCents)}, net assets ${money(rep.totalNetAssetsCents)} (undesignated surplus ${money(rep.undesignatedSurplusCents)}).`,
        };
      }
      if (type === "fund_balances") {
        const rep = await reportFundBalances(ctx.user);
        return {
          ok: true,
          rows: rep.items.length,
          card: {
            kind: "fund_balances",
            title: "Fund balances",
            subtitle: `As of ${dayStr(rep.asOf)}`,
            table: { columns: ["Fund", "Received", "Spent", "Balance"], rows: rep.items.map((b) => [b.name, fmtN(b.revenueCents), fmtN(b.expenseCents), fmtN(b.balanceCents)]) },
            csv: { name: "fund-balances", columns: ["Fund", "Received (NGN)", "Spent (NGN)", "Balance (NGN)"], rows: rep.items.map((b) => [b.name, (b.revenueCents / 100).toFixed(2), (b.expenseCents / 100).toFixed(2), (b.balanceCents / 100).toFixed(2)]) },
          },
          forModel: `Fund balances: ${rep.items.map((b) => `${b.name} ${money(b.balanceCents)}`).join("; ") || "no activity"}.`,
        };
      }
      if (type === "giving_breakdown") {
        const rep = await reportGivingBreakdown(ctx.user, from, to);
        const subtitle = `${dayStr(rep.range.from)} – ${dayStr(rep.range.to)}`;
        const byType = rep.items as { type: string; amountCents: number; count: number }[];
        const TYPE_LABELS: Record<string, string> = { tithe: "Tithe", general: "General", designated: "Designated", restricted: "Restricted", building: "Building", missions: "Missions" };
        return {
          ok: true,
          rows: byType.length,
          card: {
            kind: "financial_report",
            title: "Giving breakdown",
            subtitle,
            stats: [
              { label: "Total giving", value: fmtN(rep.totalCents) },
              { label: "Gifts", value: String(rep.giftCount) },
            ],
            table: { columns: ["Fund type", "Received", "Gifts"], rows: byType.map((r) => [TYPE_LABELS[r.type] ?? r.type, fmtN(r.amountCents), r.count]) },
            csv: { name: "giving-breakdown", columns: ["Fund type", "Received (NGN)", "Gifts"], rows: byType.map((r) => [TYPE_LABELS[r.type] ?? r.type, (r.amountCents / 100).toFixed(2), r.count]) },
          },
          forModel: `Giving breakdown ${subtitle}: total ${money(rep.totalCents)} across ${rep.giftCount} gifts. By fund type: ${byType.map((r) => `${TYPE_LABELS[r.type] ?? r.type} ${money(r.amountCents)} (${r.count} gifts)`).join(", ") || "none"}.`,
        };
      }
      throw badRequest(`Unknown reportType "${type}". Use statement_of_activities, statement_of_financial_position, fund_balances, or giving_breakdown.`);
    },
  },
  {
    name: "getGivingTrend",
    label: "Giving trend",
    description: "Monthly giving totals for the last N months (default 6, max 36), plus YTD vs last year. Finance/pastor-level access only.",
    argsSpec: '{ "months"?: 6 }',
    anyOf: ["reports.view"],
    module: "reports",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["reports.view"])) return deniedResult("getGivingTrend");
      if (!canSeeAggregateGiving(ctx.user)) return deniedResult("getGivingTrend");
      const months = Math.min(36, Math.max(1, Math.round(Number(args.months) || 6)));
      const rep = await givingReport(ctx.user, months);
      const series = rep.series.slice(-months);
      const changePct = rep.ytdLastYearCents ? Math.round(((rep.ytdCents - rep.ytdLastYearCents) / rep.ytdLastYearCents) * 100) : null;
      return {
        ok: true,
        rows: series.length,
        card: {
          kind: "financial_report",
          title: "Giving trend",
          subtitle: `Last ${series.length} months · YTD vs last year`,
          stats: [
            { label: "YTD", value: fmtN(rep.ytdCents) },
            { label: "Same period last year", value: fmtN(rep.ytdLastYearCents) },
            { label: "Avg / week", value: fmtN(rep.avgWeeklyCents) },
          ],
          table: { columns: ["Month", "Total"], rows: series.map((s) => [s.label, fmtN(s.totalCents)]) },
          csv: { name: "giving-trend", columns: ["Month", "Total (NGN)"], rows: series.map((s) => [s.label, (s.totalCents / 100).toFixed(2)]) },
        },
        forModel: `Giving trend: YTD ${money(rep.ytdCents)} vs ${money(rep.ytdLastYearCents)} the same period last year${changePct !== null ? ` (${changePct >= 0 ? "up" : "down"} ${Math.abs(changePct)}%)` : ""}; weekly average ${money(rep.avgWeeklyCents)}. Last months: ${series.map((s) => `${s.label} ${money(s.totalCents)}`).join(", ") || "no data"}. Top funds YTD: ${rep.topFunds.map((f) => `${f.fund} ${money(f.totalCents)}`).join(", ") || "none"}.`,
      };
    },
  },
  {
    name: "getAttendanceTrends",
    label: "Attendance trends",
    description: "Weekly attendance headcount for the last N weeks (default 8, max 52), with adult/kid split and per-service averages.",
    argsSpec: '{ "weeks"?: 8 }',
    anyOf: ["reports.view"],
    module: "reports",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["reports.view"])) return deniedResult("getAttendanceTrends");
      const weeks = Math.min(52, Math.max(1, Math.round(Number(args.weeks) || 8)));
      const rep = await attendanceReport(ctx.user, weeks);
      const series = rep.series.slice(-weeks);
      const avg = series.length ? Math.round(series.reduce((a, s) => a + s.headcount, 0) / series.length) : 0;
      const last = series.length ? series[series.length - 1] : null;
      return {
        ok: true,
        rows: series.length,
        card: {
          kind: "attendance",
          title: "Attendance trends",
          subtitle: `Last ${series.length} weeks`,
          stats: [
            { label: "Avg weekly", value: String(avg) },
            { label: "Latest week", value: last ? `${last.label}: ${last.headcount}` : "—" },
          ],
          table: { columns: ["Week", "Headcount", "Adults", "Kids"], rows: series.map((s) => [s.label, s.headcount, s.uniqueAdults, s.uniqueKids]) },
          csv: { name: "attendance-trend", columns: ["Week start", "Headcount", "Adults", "Kids"], rows: series.map((s) => [ymd(s.weekStart), s.headcount, s.uniqueAdults, s.uniqueKids]) },
        },
        forModel: `Attendance over the last ${series.length} weeks — average headcount ${avg}. Weekly: ${series.map((s) => `${s.label} ${s.headcount}`).join(", ") || "no events"}. By service avg: ${rep.byCampusByService.map((b) => `${b.name} ${b.avgHeadcount}`).join(", ") || "n/a"}.`,
      };
    },
  },

  // ── Live workspace tools (Assets & Facilities + cross-module pulse) ───────
  {
    name: "getAssetRegister",
    label: "Asset register",
    description: "LIVE fixed-asset register: totals by category/condition/status, portfolio value and matching assets. Use for 'what equipment do we own', 'how many vehicles', 'which assets need attention'.",
    argsSpec: '{ "search"?: "...", "category"?: "equipment|instrument|furniture|vehicle|building|it", "condition"?: "good|fair|damaged|unserviceable", "status"?: "active|in_maintenance|retired|disposed" }',
    anyOf: ["assets.view"],
    module: "assets",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["assets.view"])) return deniedResult("getAssetRegister");
      const str = (k: string) => (typeof args[k] === "string" && (args[k] as string).trim() ? String(args[k]).trim() : undefined);
      const rep = await listAssets(ctx.user, {
        q: str("search"),
        category: str("category"),
        condition: str("condition"),
        status: str("status"),
        pageSize: "20",
      });
      const rows = rep.items.slice(0, 20);
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title: "Asset register",
          subtitle: `${rep.stats.total} assets · live from the register`,
          stats: [
            { label: "Assets", value: String(rep.stats.total) },
            { label: "Portfolio value", value: fmtN(rep.stats.totalValueCents) },
            { label: "Need attention", value: String(rep.stats.needsAttention) },
          ],
          table: {
            columns: ["Asset", "Category", "Condition", "Status", "Location", "Value"],
            rows: rows.map((a) => [
              a.name,
              a.category,
              a.condition,
              a.status.replace(/_/g, " "),
              a.location ?? "—",
              fmtN(a.currentValueCents ?? a.purchaseCostCents ?? 0),
            ]),
          },
          csv: {
            name: "asset-register",
            columns: ["Asset", "Tag", "Category", "Condition", "Status", "Location", "Custodian", "Value (NGN)"],
            rows: rows.map((a) => [a.name, a.tag ?? "", a.category, a.condition, a.status, a.location ?? "", a.custodianName ?? "", ((a.currentValueCents ?? a.purchaseCostCents ?? 0) / 100).toFixed(2)]),
          },
        },
        forModel: `Live asset register: ${rep.stats.total} assets, portfolio value ${fmtN(rep.stats.totalValueCents)}, ${rep.stats.needsAttention} needing attention. By category: ${Object.entries(rep.stats.byCategory).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}. Matching assets: ${rows.map((a) => `${a.name} (${a.category}, ${a.condition}, ${a.status.replace(/_/g, " ")}, ${a.location ?? "no location"})`).join("; ") || "none match the filters"}. Use these exact figures — they were read from the register for this answer.`,
      };
    },
  },
  {
    name: "getAssetBookings",
    label: "Asset bookings",
    description: "LIVE room/vehicle/equipment bookings: pending approvals and upcoming reservations for the next N days (default 14).",
    argsSpec: '{ "days"?: 14, "status"?: "pending|approved|declined|cancelled" }',
    anyOf: ["assets.view"],
    module: "assets",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["assets.view"])) return deniedResult("getAssetBookings");
      const days = Math.min(90, Math.max(1, Math.round(Number(args.days) || 14)));
      const status = typeof args.status === "string" && ["pending", "approved", "declined", "cancelled"].includes(args.status) ? args.status : null;
      const horizon = addDays(new Date(), days);
      const rep = await listBookings(ctx.user, { upcoming: "1", ...(status ? { status } : {}) });
      const items = rep.items
        .filter((b) => new Date(b.startAt) <= horizon)
        .filter((b) => (status ? b.status === status : b.status === "pending" || b.status === "approved"))
        .slice(0, 20);
      const pending = items.filter((b) => b.status === "pending").length;
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Asset bookings",
          subtitle: `Next ${days} days · pending and approved`,
          stats: [
            { label: "Bookings", value: String(items.length) },
            { label: "Awaiting approval", value: String(pending) },
          ],
          table: {
            columns: ["Asset", "Title", "Requested by", "When", "Status"],
            rows: items.map((b) => [b.assetName, b.title, b.requesterName ?? "—", `${dayStr(b.startAt)} ${new Date(b.startAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`, b.status]),
          },
        },
        forModel: `Live asset bookings for the next ${days} days: ${items.map((b) => `${b.title} — ${b.assetName}, requested by ${b.requesterName ?? "unknown"}, ${dayStr(b.startAt)}, status ${b.status}`).join("; ") || "no bookings in this window"}. ${pending} awaiting approval. Ground your answer in these live entries.`,
      };
    },
  },
  {
    name: "getAssetDetail",
    label: "Asset detail",
    description: "LIVE detail for one asset: condition, location, custodian, value, GL posting state, maintenance history and bookings. Pass assetId (preferred) or a search name/tag.",
    argsSpec: '{ "assetId"?: "<id>", "search"?: "projector" } — one is required',
    anyOf: ["assets.view"],
    module: "assets",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["assets.view"])) return deniedResult("getAssetDetail");
      let id = typeof args.assetId === "string" ? args.assetId.trim() : "";
      if (!id) {
        const term = typeof args.search === "string" ? args.search.trim() : "";
        if (!term) throw badRequest("assetId or search is required.");
        const found = await listAssets(ctx.user, { q: term, pageSize: "5" });
        id = found.items[0]?.id ?? "";
        if (!id) return { ok: true, rows: 0, forModel: `No asset matching "${term}" was found in the live register.` };
      }
      const d = await getAsset(ctx.user, id);
      const a = d.asset;
      const rows: (string | number)[][] = [
        ["Category", a.category], ["Condition", a.condition], ["Status", a.status.replace(/_/g, " ")],
        ["Location", a.location ?? "—"], ["Custodian", a.custodianName ?? "—"],
        ["Value", fmtN(a.currentValueCents ?? a.purchaseCostCents ?? 0)],
        ["In GL", a.acquisitionPosted ? "Yes" : "No"],
        ["Maintenance entries", String(d.maintenance.length)], ["Bookings", String(d.bookings.length)],
      ];
      return {
        ok: true,
        rows: 1,
        card: {
          kind: "table",
          title: a.name,
          subtitle: `${a.tag ? `Tag ${a.tag} · ` : ""}live asset record`,
          table: { columns: ["Field", "Value"], rows },
        },
        forModel: `Live asset record for ${a.name}: ${rows.map(([k, v]) => `${k} ${v}`).join("; ")}. Recent maintenance: ${d.maintenance.slice(0, 5).map((m) => `${dayStr(m.servicedOn)} ${m.description} (${m.vendorName ?? "no vendor"})`).join("; ") || "none"}. Recent bookings: ${d.bookings.slice(0, 5).map((b) => `${b.title} ${dayStr(b.startAt)} ${b.status}`).join("; ") || "none"}.`,
      };
    },
  },
  {
    name: "getLivePulse",
    label: "Live church pulse",
    description: "A right-now snapshot across the app: latest Sunday attendance, first-time guests and follow-ups due, group health, asset condition and pending bookings, and upcoming events. Giving MTD vs budget appears only for finance/pastor-level roles. Only sections your role can see are included.",
    argsSpec: "{} — no arguments",
    anyOf: ["reports.view", "assets.view", "events.view"],
    module: ["reports", "assets", "events"],
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["reports.view", "assets.view", "events.view"])) return deniedResult("getLivePulse");
      const sections: string[] = [];
      const stats: { label: string; value: string }[] = [];
      const tableRows: (string | number)[][] = [];
      const jobs: Promise<void>[] = [];

      if (can(ctx.user, "reports.view")) {
        jobs.push((async () => {
          const w = await thisWeekReport(ctx.user);
          stats.push(
            { label: "Latest Sunday", value: String(w.attendanceThisWeek) },
            { label: "First-time guests", value: String(w.firstTimeGuests.length) },
            { label: "Follow-ups due", value: String(w.followUpsPending) },
          );
          tableRows.push(
            ["Attendance", `latest week ${w.attendanceThisWeek} (previous ${w.attendanceLastWeek})`],
            ["Guests", `${w.firstTimeGuests.length} first-time · ${w.followUpsPending} follow-ups due`],
          );
          sections.push("attendance and guests");
          // Church-wide giving totals are finance/pastor-only (same gate as the
          // dashboard and the This Week report). Never emit a zeroed figure.
          if (canSeeAggregateGiving(ctx.user)) {
            stats.push({ label: "Giving MTD", value: fmtN(w.givingMtdCents) });
            tableRows.push([
              "Giving",
              `${fmtN(w.givingMtdCents)} month-to-date${w.givingBudgetCents ? ` of ${fmtN(w.givingBudgetCents)} budget` : ""}`,
            ]);
            sections.push("giving");
          }
          const g = await groupsReport(ctx.user);
          stats.push({ label: "Active groups", value: String(g.groups.length) });
          tableRows.push(["Groups", `${g.groups.length} active · ${g.leaderless.length} without a leader · ${g.joinRequestsPending} join requests`]);
          sections.push("groups");
        })());
      }
      if (can(ctx.user, "assets.view")) {
        jobs.push((async () => {
          const [assets, bookings] = await Promise.all([
            listAssets(ctx.user, { pageSize: "1" }),
            listBookings(ctx.user, { upcoming: "1" }),
          ]);
          const pending = bookings.items.filter((b) => b.status === "pending").length;
          stats.push(
            { label: "Assets", value: String(assets.stats.total) },
            { label: "Need attention", value: String(assets.stats.needsAttention) },
            { label: "Pending bookings", value: String(pending) },
          );
          tableRows.push([
            "Assets & facilities",
            `${assets.stats.total} assets · ${assets.stats.needsAttention} need attention · ${pending} bookings awaiting approval`,
          ]);
          sections.push("assets and bookings");
        })());
      }
      if (can(ctx.user, "events.view")) {
        jobs.push((async () => {
          const evs = await listEvents(ctx.user, { from: ymd(new Date()), to: ymd(addDays(new Date(), 14)) });
          const items = (evs.items ?? []).slice(0, 5);
          stats.push({ label: "Events · 14d", value: String(items.length) });
          tableRows.push(["Events", items.length ? items.map((e) => `${e.name} ${dayStr(e.startsAt)}`).join(", ") : "nothing scheduled in the next 14 days"]);
          sections.push("events");
        })());
      }
      await Promise.all(jobs);

      if (!tableRows.length) {
        return { ok: false, rows: 0, forModel: "No live workspace sections are available to this user." };
      }
      const asOf = new Date().toISOString();
      return {
        ok: true,
        rows: tableRows.length,
        card: {
          kind: "table",
          title: "Live church pulse",
          subtitle: `Read just now · ${asOf.slice(11, 16)} UTC`,
          stats,
          table: { columns: ["Area", "Right now"], rows: tableRows },
        },
        forModel: `LIVE workspace snapshot read at ${asOf}. Included sections: ${sections.join(", ")}. ${tableRows.map(([k, v]) => `${k}: ${v}`).join(". ")}. These are current operational figures — ground your answer in them and say "as of just now" if you mention freshness. Sections outside the user's access are not included.`,
      };
    },
  },
  {
    name: "getGroupsHealth",
    label: "Group health",
    description: "LIVE group health: active groups, leaders, capacity/fill rate, average attendance, absentees, leaderless groups and pending join requests.",
    argsSpec: "{} — no arguments",
    anyOf: ["reports.view"],
    module: "reports",
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["reports.view"])) return deniedResult("getGroupsHealth");
      const d = await groupsReport(ctx.user);
      const rows = d.groups.slice(0, 20);
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title: "Group health",
          subtitle: `${d.groups.length} active groups · live`,
          stats: [
            { label: "Active groups", value: String(d.groups.length) },
            { label: "Leaderless", value: String(d.leaderless.length) },
            { label: "Join requests", value: String(d.joinRequestsPending) },
          ],
          table: {
            columns: ["Group", "Leader", "Members", "Fill", "Avg attendance", "Absentees"],
            rows: rows.map((g) => [g.name, g.leader ?? "No leader", `${g.memberCount}${g.capacity ? ` / ${g.capacity}` : ""}`, g.fillRate == null ? "—" : `${g.fillRate}%`, g.avgAttendance, g.absenteeCount]),
          },
        },
        forModel: `Live group health: ${d.groups.length} active groups; ${d.leaderless.length} without a leader (${d.leaderless.join(", ") || "none"}); ${d.joinRequestsPending} pending join requests. Groups: ${rows.map((g) => `${g.name} — leader ${g.leader ?? "none"}, ${g.memberCount} members, attendance ${g.avgAttendance}, absentees ${g.absenteeCount}`).join("; ") || "none"}.`,
      };
    },
  },
  {
    name: "getNewPeople",
    label: "New people",
    description: "LIVE first-time guests and lifecycle moves for the last N days (default 30): who arrived, who is in a group, follow-up state and integrations.",
    argsSpec: '{ "days"?: 30 }',
    anyOf: ["reports.view"],
    module: "reports",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["reports.view"])) return deniedResult("getNewPeople");
      const days = Math.min(365, Math.max(1, Math.round(Number(args.days) || 30)));
      const d = await newPeopleReport(ctx.user, days);
      const inGroup = d.firstTime.filter((f) => f.inGroup).length;
      const pending = d.firstTime.filter((f) => f.followUpStatus !== "completed").length;
      return {
        ok: true,
        rows: d.firstTime.length + d.movedStages.length,
        card: {
          kind: "table",
          title: "New people",
          subtitle: `Last ${days} days · live`,
          stats: [
            { label: "First-time guests", value: String(d.firstTime.length) },
            { label: "In a group", value: `${d.firstTime.length ? Math.round((inGroup / d.firstTime.length) * 100) : 0}%` },
            { label: "Follow-ups pending", value: String(pending) },
          ],
          table: {
            columns: ["Name", "First visit", "Group", "Follow-up"],
            rows: d.firstTime.slice(0, 20).map((f) => [f.name, dayStr(f.firstVisitAt), f.inGroup ? "In group" : "No group", f.followUpStatus.replace(/_/g, " ")]),
          },
        },
        forModel: `Live new-people data for the last ${days} days: ${d.firstTime.length} first-time guests, ${inGroup} in a group, ${pending} follow-ups pending, ${d.guestsToIntegrating} moved to attender/member. Guests: ${d.firstTime.slice(0, 20).map((f) => `${f.name} (${dayStr(f.firstVisitAt)}, ${f.inGroup ? "in a group" : "no group"}, follow-up ${f.followUpStatus})`).join("; ") || "none"}. Stage moves: ${d.movedStages.slice(0, 10).map((m) => `${m.name}: ${m.from ?? "—"} → ${m.to}`).join("; ") || "none"}.`,
      };
    },
  },
  // ── the remaining workspace modules ────────────────────────────────────────
  {
    name: "getCheckinOverview",
    label: "Check-in overview",
    description: "LIVE check-in sessions and, for one event, a room-by-room roster with child counts and allergy counts. Never exposes pickup codes, guardian phone numbers or allergy details.",
    argsSpec: '{ "eventId"?: "<id>" } — omit for open sessions',
    anyOf: ["checkin.view"],
    module: "checkin",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["checkin.view"])) return deniedResult("getCheckinOverview");
      const eventId = typeof args.eventId === "string" ? args.eventId.trim() : "";
      if (eventId) {
        const r = await staffRoster(ctx.user, eventId);
        const rooms = r.byRoom ?? [];
        return {
          ok: true,
          rows: rooms.length,
          card: {
            kind: "table",
            title: "Check-in rooms",
            subtitle: "Live roster · sensitive details withheld",
            stats: [
              { label: "Rooms", value: String(rooms.length) },
              { label: "Children", value: String(rooms.reduce((a, x) => a + (x.children?.length ?? 0), 0)) },
            ],
            table: {
              columns: ["Room", "Children", "Allergy flags"],
              rows: rooms.map((x) => [x.room, x.children?.length ?? 0, x.allergyCount ?? 0]),
            },
          },
          forModel: `Live check-in roster for event ${eventId}: ${rooms.map((r2) => `${r2.room} has ${r2.children?.length ?? 0} children and ${r2.allergyCount ?? 0} allergy flags`).join("; ") || "no rooms yet"}. Pickup codes, guardian phone numbers and allergy details are intentionally withheld — direct the user to the Check-in module if they need them.`,
        };
      }
      const s = await listSessions(ctx.user);
      const items = s.items ?? [];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Open check-in sessions",
          subtitle: `${items.length} currently open`,
          table: {
            columns: ["Event", "Opens", "Mode", "Opened by"],
            rows: items.map((x) => [x.eventName ?? "—", dayStr(x.opensAt), x.mode, x.createdByName ?? "—"]),
          },
        },
        forModel: `Open check-in sessions right now: ${items.map((x) => `${x.eventName} opened ${dayStr(x.opensAt)} in ${x.mode} mode by ${x.createdByName}`).join("; ") || "none open"}. Device tokens are never included.`,
      };
    },
  },
  {
    name: "getEventDetails",
    label: "Event details",
    description: "LIVE detail for one event: headcount, attendance list, volunteers, and optionally registration seats and revenue. Registration rows never include QR tokens or phone numbers.",
    argsSpec: '{ "eventId": "<id>", "registrations"?: true }',
    anyOf: ["events.view"],
    module: "events",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["events.view"])) return deniedResult("getEventDetails");
      const eventId = String(args.eventId ?? "").trim();
      if (!eventId) throw badRequest("eventId is required.");
      const d = await getEventDetail(ctx.user, eventId);
      const att = (d.attendance ?? []) as { name: string; status: string; method?: string | null; roomText?: string | null }[];
      const overview = args.registrations === true ? await getRegistrationOverview(ctx.user, eventId) : null;
      const stats = [
        { label: "Headcount", value: String(d.headcount ?? 0) },
        { label: "Attendance rows", value: String(att.length) },
        { label: "Volunteers", value: String((d.assignments ?? []).length) },
      ];
      if (overview) {
        stats.push(
          { label: "Confirmed seats", value: String(overview.stats?.confirmedSeats ?? 0) },
          { label: "Remaining", value: String(overview.stats?.remainingSeats ?? 0) },
          { label: "Revenue", value: fmtN(overview.stats?.revenueCents ?? 0) },
        );
      }
      return {
        ok: true,
        rows: att.length,
        card: {
          kind: "table",
          title: d.event?.name ?? "Event",
          subtitle: `${dayStr(d.event?.startsAt)} · live`,
          stats,
          table: {
            columns: ["Name", "Status", "Method", "Room"],
            rows: att.slice(0, 20).map((a) => [a.name, a.status, a.method ?? "—", a.roomText ?? "—"]),
          },
        },
        forModel: `Live event "${d.event?.name}" on ${dayStr(d.event?.startsAt)}: headcount ${d.headcount}, ${att.length} attendance rows, ${(d.assignments ?? []).length} volunteer assignments. ${overview ? `Registration: ${overview.stats?.confirmedSeats ?? 0} confirmed seats, ${overview.stats?.pendingSeats ?? 0} pending, ${overview.stats?.remainingSeats ?? 0} remaining, revenue ${fmtN(overview.stats?.revenueCents ?? 0)}.` : ""} Attendance sample: ${att.slice(0, 10).map((a) => `${a.name} (${a.status})`).join("; ") || "none"}.`,
      };
    },
  },
  {
    name: "getRegistrationList",
    label: "Event registrations",
    description: "LIVE registrations for an event, with ticket type, status, quantity and payment totals. QR tokens and guest phone numbers are never included.",
    argsSpec: '{ "eventId": "<id>", "status"?: "confirmed|pending|waitlist" }',
    anyOf: ["events.view"],
    module: "events",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["events.view"])) return deniedResult("getRegistrationList");
      const eventId = String(args.eventId ?? "").trim();
      if (!eventId) throw badRequest("eventId is required.");
      const status = typeof args.status === "string" ? args.status.trim() : undefined;
      const r = await listRegistrations(ctx.user, eventId, status ? { status } : {});
      const items = (r.items ?? []) as {
        name?: string; ticketTypeName?: string; quantity?: number; status?: string;
        amountDueCents?: number; amountPaidCents?: number; checkedInSeats?: number;
      }[];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Event registrations",
          subtitle: `${items.length} shown · live`,
          stats: [
            { label: "Registrations", value: String(items.length) },
            { label: "Seats", value: String(items.reduce((a, x) => a + (x.quantity ?? 0), 0)) },
            { label: "Collected", value: fmtN(items.reduce((a, x) => a + (x.amountPaidCents ?? 0), 0)) },
          ],
          table: {
            columns: ["Name", "Ticket", "Seats", "Status", "Paid"],
            rows: items.slice(0, 20).map((x) => [x.name ?? "—", x.ticketTypeName ?? "—", x.quantity ?? 0, x.status ?? "—", fmtN(x.amountPaidCents ?? 0)]),
          },
        },
        forModel: `Live registrations for event ${eventId}: ${items.length} records, ${items.reduce((a, x) => a + (x.quantity ?? 0), 0)} seats, ${fmtN(items.reduce((a, x) => a + (x.amountPaidCents ?? 0), 0))} collected. Sample: ${items.slice(0, 8).map((x) => `${x.name} — ${x.ticketTypeName}, ${x.quantity} seats, ${x.status}`).join("; ") || "none"}. QR tokens and contact numbers are deliberately excluded.`,
      };
    },
  },
  {
    name: "getCommsOverview",
    label: "Communication history",
    description: "LIVE sent/scheduled messages and campaign performance: channel, status, recipients, delivery, bounces and failures. Individual contact addresses are never included.",
    argsSpec: '{ "channel"?: "sms|email|whatsapp" }',
    anyOf: ["comms.view"],
    module: "comms",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["comms.view"])) return deniedResult("getCommsOverview");
      const channel = typeof args.channel === "string" ? args.channel.trim() : "";
      const msgs = (await listCommsMessages(ctx.user)).items as {
        channel?: string; subject?: string; status?: string; sentAt?: string | Date | null;
        recipientCount?: number; deliveredCount?: number; bouncedCount?: number; failedCount?: number;
      }[];
      const items = (channel ? msgs.filter((m) => m.channel === channel) : msgs).slice(0, 20);
      let campaigns: { name?: string; channel?: string; total?: number; delivered?: number; bounced?: number; failed?: number }[] = [];
      try { campaigns = (await campaignStats(ctx.user)) as typeof campaigns; } catch { /* campaign module may be empty */ }
      return {
        ok: true,
        rows: items.length + campaigns.length,
        card: {
          kind: "table",
          title: "Communication history",
          subtitle: "Live message and campaign activity",
          stats: [
            { label: "Messages", value: String(items.length) },
            { label: "Delivered", value: String(items.reduce((a, m) => a + (m.deliveredCount ?? 0), 0)) },
            { label: "Failed", value: String(items.reduce((a, m) => a + (m.failedCount ?? 0), 0)) },
          ],
          table: {
            columns: ["Subject", "Channel", "Status", "Sent", "Recipients"],
            rows: items.map((m) => [m.subject ?? "—", m.channel ?? "—", m.status ?? "—", m.sentAt ? dayStr(m.sentAt) : "—", m.recipientCount ?? 0]),
          },
        },
        forModel: `Live communications: ${items.length} messages${channel ? ` on ${channel}` : ""}, ${items.reduce((a, m) => a + (m.deliveredCount ?? 0), 0)} delivered, ${items.reduce((a, m) => a + (m.bouncedCount ?? 0), 0)} bounced, ${items.reduce((a, m) => a + (m.failedCount ?? 0), 0)} failed. Campaign stats: ${campaigns.slice(0, 5).map((c) => `${c.name ?? "campaign"} (${c.channel ?? "mixed"}) ${c.total ?? 0} sent, ${c.delivered ?? 0} delivered`).join("; ") || "none"}. Sample messages: ${items.slice(0, 8).map((m) => `${m.subject ?? "untitled"} — ${m.status}`).join("; ") || "none"}. Contact addresses are withheld.`,
      };
    },
  },
  {
    name: "getAudiencePreview",
    label: "Audience preview",
    description: "LIVE count of people matching a communication segment (stage, group, tag or consent category) — counts and first names only, no contact details.",
    argsSpec: '{ "stage"?: "leader", "channel"?: "sms|email|whatsapp", "consentCategory"?: "..." }',
    anyOf: ["comms.view"],
    module: "comms",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["comms.view"])) return deniedResult("getAudiencePreview");
      const q: Record<string, string> = {};
      for (const k of ["stage", "channel", "consentCategory"]) {
        if (typeof args[k] === "string" && String(args[k]).trim()) q[k] = String(args[k]).trim();
      }
      const p = await previewSegment(ctx.user, q);
      const sample = (p.sample ?? []) as { name?: string }[];
      return {
        ok: true,
        rows: p.count ?? sample.length,
        card: {
          kind: "table",
          title: "Audience preview",
          subtitle: "Live, consent-filtered count",
          stats: [
            { label: "People", value: String(p.count ?? sample.length) },
            ...(p.byFirstChannel ? Object.entries(p.byFirstChannel as Record<string, number>).slice(0, 3).map(([k, v]) => ({ label: k, value: String(v) })) : []),
          ],
          table: { columns: ["Sample"], rows: sample.slice(0, 12).map((s) => [s.name ?? "—"]) },
        },
        forModel: `Live consent-filtered audience size: ${p.count ?? sample.length} people. Sample first names: ${sample.slice(0, 8).map((s) => s.name).join(", ") || "none"}. No contact details are exposed.`,
      };
    },
  },
  {
    name: "getConsentOverview",
    label: "Consent overview",
    description: "LIVE contact-consent state by channel across the directory, with opt-in counts and per-person preferences. Phone/email values are withheld.",
    argsSpec: '{ "search"?: "surname" }',
    anyOf: ["consent.view"],
    module: "comms",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["consent.view"])) return deniedResult("getConsentOverview");
      const search = typeof args.search === "string" ? args.search.trim() : undefined;
      const r = await listConsent(ctx.user, search);
      const items = (r.items ?? []) as { name?: string; prefs?: { channel?: string; optedIn?: boolean }[] }[];
      const channels = new Map<string, number>();
      for (const p of items) for (const pref of p.prefs ?? []) {
        if (pref.optedIn && pref.channel) channels.set(pref.channel, (channels.get(pref.channel) ?? 0) + 1);
      }
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Consent overview",
          subtitle: `${items.length} people · live`,
          stats: [...channels.entries()].map(([k, v]) => ({ label: k, value: String(v) })),
          table: {
            columns: ["Person", "Opted-in channels"],
            rows: items.slice(0, 20).map((p) => [p.name ?? "—", (p.prefs ?? []).filter((x) => x.optedIn).map((x) => x.channel).join(", ") || "none"]),
          },
        },
        forModel: `Live consent overview for ${items.length} people. Opted-in counts by channel: ${[...channels.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "none"}. Sample: ${items.slice(0, 8).map((p) => `${p.name} (${(p.prefs ?? []).filter((x) => x.optedIn).map((x) => x.channel).join("/") || "none"})`).join("; ") || "none"}. Contact values are withheld.`,
      };
    },
  },
  {
    name: "getWhatsAppOverview",
    label: "WhatsApp activity",
    description: "LIVE WhatsApp connection state, conversation counts and broadcast outcomes. Account tokens and webhook secrets are never exposed.",
    argsSpec: "{} — no arguments",
    anyOf: ["comms.view"],
    module: "whatsapp",
    run: async (_args, ctx) => {
      // The channel module must be ON (filterToolsFor) and reading member
      // conversations additionally requires directory access.
      if (!can(ctx.user, "comms.view") || !can(ctx.user, "people.view")) return deniedResult("getWhatsAppOverview");
      const [convos, broadcasts] = await Promise.all([
        listWaConversations(ctx.user).catch(() => ({ items: [] as Record<string, unknown>[] })),
        listBroadcasts(ctx.user).catch(() => ({ items: [] as Record<string, unknown>[] })),
      ]);
      const cs = (convos.items ?? []) as { displayName?: string; optedIn?: boolean; lastMessage?: { direction?: string; status?: string; createdAt?: string | Date } | null }[];
      const bs = (broadcasts.items ?? []) as { name?: string; status?: string; sentCount?: number; failedCount?: number; sentAt?: string | Date | null }[];
      return {
        ok: true,
        rows: cs.length + bs.length,
        card: {
          kind: "table",
          title: "WhatsApp activity",
          subtitle: "Live conversations and broadcasts",
          stats: [
            { label: "Conversations", value: String(cs.length) },
            { label: "Opted in", value: String(cs.filter((c) => c.optedIn).length) },
            { label: "Broadcasts", value: String(bs.length) },
          ],
          table: {
            columns: ["Name", "Last message", "Status"],
            rows: cs.slice(0, 20).map((c) => [c.displayName ?? "—", c.lastMessage?.direction ?? "—", c.lastMessage?.status ?? "—"]),
          },
        },
        forModel: `Live WhatsApp activity: ${cs.length} conversations, ${cs.filter((c) => c.optedIn).length} opted in; ${bs.length} broadcasts with ${bs.reduce((a, b) => a + (b.sentCount ?? 0), 0)} sent and ${bs.reduce((a, b) => a + (b.failedCount ?? 0), 0)} failed. Recent broadcast sample: ${bs.slice(0, 5).map((b) => `${b.name} (${b.status})`).join("; ") || "none"}. Tokens and webhook secrets are never included.`,
      };
    },
  },
  {
    name: "searchDocuments",
    label: "Document library",
    description: "LIVE document library search: titles, categories, access level, review status and ownership. File contents, storage keys and download URLs are never included.",
    argsSpec: '{ "query"?: "...", "scope"?: "mine|favorites|recent" }',
    anyOf: ["documents.view"],
    module: "documents",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["documents.view"])) return deniedResult("searchDocuments");
      const q = typeof args.query === "string" ? args.query.trim() : "";
      const scope = typeof args.scope === "string" && ["mine", "favorites", "recent"].includes(args.scope) ? args.scope : undefined;
      const rep = await listDocuments(ctx.user, { ...(q ? { q } : {}), ...(scope ? { scope } : {}), pageSize: "20" });
      const items = (rep.items ?? []) as { title?: string; category?: string; accessLevel?: string; status?: string; ownerName?: string; updatedAt?: string | Date; versionCount?: number }[];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Document library",
          subtitle: `${rep.total ?? items.length} matching documents · live`,
          stats: [
            { label: "Documents", value: String(rep.total ?? items.length) },
            { label: "Pending review", value: String(rep.stats?.pendingReview ?? 0) },
            { label: "Expiring soon", value: String(rep.stats?.expiringSoon ?? 0) },
          ],
          table: {
            columns: ["Title", "Category", "Access", "Status", "Owner"],
            rows: items.slice(0, 20).map((d) => [d.title ?? "—", d.category ?? "—", d.accessLevel ?? "—", d.status ?? "—", d.ownerName ?? "—"]),
          },
        },
        forModel: `Live document library: ${rep.total ?? items.length} matching documents, ${rep.stats?.pendingReview ?? 0} pending review, ${rep.stats?.expiringSoon ?? 0} expiring soon. Sample: ${items.slice(0, 10).map((d) => `${d.title} (${d.category}, ${d.accessLevel}, ${d.status})`).join("; ") || "none"}. Contents and download URLs are not exposed through this tool.`,
      };
    },
  },
  {
    name: "getPipelineOverview",
    label: "Follow-up pipeline",
    description: "LIVE pipeline board, stalled people, overdue follow-up tasks and rule-based suggestions. Use for 'who is stalled' and 'what follow-ups are due'.",
    argsSpec: '{ "tasks"?: true }',
    anyOf: ["pipeline.view", "pipeline.tasks.own", "pipeline.tasks.all"],
    module: "pipeline",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["pipeline.view", "pipeline.tasks.own", "pipeline.tasks.all"])) return deniedResult("getPipelineOverview");
      const [boardData, attention] = await Promise.all([pipelineBoard(ctx.user), pipelineNeedsAttention(ctx.user)]);
      const columns = boardData.columns ?? [];
      const stats = [
        { label: "Stages", value: String(columns.length) },
        { label: "Stalled people", value: String(attention.stalledCount ?? 0) },
        { label: "Overdue tasks", value: String(attention.overdueCount ?? 0) },
      ];
      const rows: (string | number)[][] = columns.map((c) => [c.name, c.cards?.length ?? 0, c.stalledCount ?? 0]);
      if (args.tasks === true && (can(ctx.user, "pipeline.tasks.all") || can(ctx.user, "pipeline.tasks.own"))) {
        const t = await listPipelineTasks(ctx.user, can(ctx.user, "pipeline.tasks.all") ? "all" : "own");
        for (const task of (t.items ?? []).slice(0, 10)) {
          rows.push([`Task: ${task.personName ?? "—"}`, task.title ?? "", task.dueDate ? dayStr(task.dueDate) : ""]);
        }
      }
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title: "Follow-up pipeline",
          subtitle: "Live board and care gaps",
          stats,
          table: { columns: ["Stage / task", "People / title", "Stalled / due"], rows },
        },
        forModel: `Live pipeline: ${columns.length} stages. Stalled people ${attention.stalledCount}: ${(attention.stalled ?? []).slice(0, 8).map((s) => `${s.name} in ${s.stageName} ${s.daysInStage}d`).join("; ") || "none"}. Overdue tasks ${attention.overdueCount}: ${(attention.overdueTasks ?? []).slice(0, 8).map((t2) => `${t2.personName} — ${t2.title}`).join("; ") || "none"}. Stage counts: ${columns.map((c) => `${c.name} ${c.cards?.length ?? 0}`).join(", ")}.`,
      };
    },
  },
  {
    name: "getMeetings",
    label: "Meetings",
    description: "LIVE meetings: live/upcoming/invited lists, or full detail (participants, agenda, messages) for one meeting you can see.",
    argsSpec: '{ "meetingId"?: "<id>" } — omit for the meeting list',
    anyOf: ["meetings.view"],
    module: "meetings",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["meetings.view"])) return deniedResult("getMeetings");
      const id = typeof args.meetingId === "string" ? args.meetingId.trim() : "";
      if (id) {
        const d = await getMeetingDetail(ctx.user, id);
        const m = d.meeting as { title?: string; scheduledAt?: string | Date; category?: string; agenda?: string };
        return {
          ok: true,
          rows: (d.participants ?? []).length + (d.messages ?? []).length,
          card: {
            kind: "table",
            title: m?.title ?? "Meeting",
            subtitle: `${dayStr(m?.scheduledAt)} · ${m?.category ?? "meeting"}`,
            stats: [
              { label: "Participants", value: String((d.participants ?? []).length) },
              { label: "Messages", value: String((d.messages ?? []).length) },
              { label: "Recordings", value: String((d.recordings ?? []).length) },
            ],
            table: {
              columns: ["Participant", "Role", "Status"],
              rows: (d.participants ?? []).slice(0, 20).map((p) => [p.name ?? "—", p.role ?? "—", p.status ?? "—"]),
            },
          },
          forModel: `Live meeting "${m?.title}" on ${dayStr(m?.scheduledAt)}. Agenda: ${String(m?.agenda ?? "none").slice(0, 400)}. Participants: ${(d.participants ?? []).slice(0, 10).map((p) => `${p.name} (${p.status})`).join("; ") || "none"}. Recent chat: ${(d.messages ?? []).slice(-5).map((x) => `${x.senderName}: ${String(x.body).slice(0, 120)}`).join(" | ") || "none"}.`,
        };
      }
      const r = await listMeetings(ctx.user);
      const upcoming = (r.upcoming ?? []) as { title?: string; scheduledAt?: string | Date; hostName?: string; participantCount?: number }[];
      return {
        ok: true,
        rows: upcoming.length + (r.live ?? []).length,
        card: {
          kind: "table",
          title: "Meetings",
          subtitle: "Live and upcoming · scoped to your access",
          stats: [
            { label: "Live now", value: String((r.live ?? []).length) },
            { label: "Upcoming", value: String(upcoming.length) },
            { label: "Invited", value: String((r.invited ?? []).length) },
          ],
          table: {
            columns: ["Title", "When", "Host", "Participants"],
            rows: upcoming.slice(0, 20).map((m) => [m.title ?? "—", dayStr(m.scheduledAt), m.hostName ?? "—", m.participantCount ?? 0]),
          },
        },
        forModel: `Live meetings: ${(r.live ?? []).length} in progress, ${upcoming.length} upcoming, ${(r.invited ?? []).length} invitations. Upcoming: ${upcoming.slice(0, 8).map((m) => `${m.title} on ${dayStr(m.scheduledAt)} hosted by ${m.hostName}`).join("; ") || "none"}.`,
      };
    },
  },
  {
    name: "getWorkflows",
    label: "Workflows & automations",
    description: "LIVE automation definitions, active state and recent runs (fired/suppressed) — helps answer 'is the welcome workflow running?'",
    argsSpec: '{} — no arguments',
    anyOf: ["workflows.view"],
    module: "workflows",
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["workflows.view"])) return deniedResult("getWorkflows");
      const [defs, runs] = await Promise.all([
        listWorkflows(ctx.user),
        listWorkflowRuns(ctx.user, { limit: 20 }),
      ]);
      const items = defs.items ?? [];
      const runItems = runs.items ?? [];
      return {
        ok: true,
        rows: items.length + runItems.length,
        card: {
          kind: "table",
          title: "Workflows",
          subtitle: `${items.filter((w) => w.isActive).length} active · live`,
          stats: [
            { label: "Workflows", value: String(items.length) },
            { label: "Recent runs", value: String(runItems.length) },
            { label: "Suppressed", value: String(runItems.filter((x) => /suppress/i.test(x.status ?? "")).length) },
          ],
          table: {
            columns: ["Workflow", "Trigger", "Active", "Fired"],
            rows: items.slice(0, 20).map((w) => [w.name ?? "—", w.triggerType ?? "—", w.isActive ? "Yes" : "No", w.stats?.fired ?? 0]),
          },
        },
        forModel: `Live workflows: ${items.length} defined, ${items.filter((w) => w.isActive).length} active. ${items.slice(0, 8).map((w) => `${w.name} (${w.triggerType}, ${w.isActive ? "active" : "paused"}, ${w.stats?.fired ?? 0} fired, ${w.stats?.suppressed ?? 0} suppressed)`).join("; ") || "none"}. Recent runs: ${runItems.slice(0, 8).map((r2) => `${r2.workflow?.name ?? "workflow"} for ${r2.subjectName ?? "subject"} — ${r2.status}`).join("; ") || "none"}.`,
      };
    },
  },
  {
    name: "getMyPortal",
    label: "Your member portal",
    description: "LIVE self-only portal data: your household, groups, serving schedule, children, giving visibility, prayer requests and upcoming events.",
    argsSpec: "{} — no arguments; always scoped to the signed-in person",
    anyOf: ["portal.use"],
    module: "portal",
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["portal.use"])) return deniedResult("getMyPortal");
      const me = await getPortalMe(ctx.user);
      const schedule = (me.schedule ?? []) as { roleName?: string; eventName?: string; startsAt?: string | Date; status?: string }[];
      return {
        ok: true,
        rows: schedule.length + (me.groups ?? []).length + (me.upcomingEvents ?? []).length,
        card: {
          kind: "table",
          title: `${me.person?.preferredName ?? me.person?.firstName ?? "Your"} portal`,
          subtitle: "Live, self-only view",
          stats: [
            { label: "Groups", value: String((me.groups ?? []).length) },
            { label: "Serving slots", value: String(schedule.length) },
            { label: "Children", value: String((me.children ?? []).length) },
          ],
          table: {
            columns: ["When", "Role / event", "Status"],
            rows: schedule.slice(0, 20).map((s) => [dayStr(s.startsAt), `${s.roleName ?? "Role"} · ${s.eventName ?? "event"}`, s.status ?? "—"]),
          },
        },
        forModel: `Live member portal for ${me.person?.name ?? "the user"}: ${(me.groups ?? []).length} groups, ${schedule.length} serving slots, ${(me.children ?? []).length} children, ${(me.prayerRequests ?? []).length} prayer requests. Serving: ${schedule.slice(0, 8).map((s) => `${s.roleName} at ${s.eventName} on ${dayStr(s.startsAt)} (${s.status})`).join("; ") || "none"}. Upcoming events: ${(me.upcomingEvents ?? []).slice(0, 5).map((e) => `${e.name} ${dayStr(e.startsAt)}`).join("; ") || "none"}. This is strictly the user's own data.`,
      };
    },
  },
  {
    name: "getCelebrations",
    label: "Celebrations",
    description: "LIVE birthdays and anniversaries this week/month. Contact details only appear for people the caller is allowed to see.",
    argsSpec: '{ "range"?: "today|week|month" }',
    anyOf: ["celebrations.view"],
    module: "celebration",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["celebrations.view"])) return deniedResult("getCelebrations");
      const range = (
        typeof args.range === "string" && ["today", "week", "month"].includes(args.range)
          ? args.range
          : "week"
      ) as "today" | "week" | "month";
      const r = await listCelebrations(ctx.user, { range, type: "all" });
      const items = (r.items ?? []) as { firstName?: string; lastName?: string; displayDate?: string; celebrationType?: string; daysUntilDisplay?: string }[];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Celebrations",
          subtitle: `${range === "week" ? "This week" : range === "month" ? "This month" : "Today"} · live`,
          stats: [
            { label: "Today", value: String(r.stats?.today ?? 0) },
            { label: "This week", value: String(r.stats?.thisWeek ?? 0) },
            { label: "This month", value: String(r.stats?.thisMonth ?? 0) },
          ],
          table: {
            columns: ["Name", "Type", "When"],
            rows: items.slice(0, 20).map((p) => [`${p.firstName ?? ""} ${p.lastName ?? ""}`.trim(), p.celebrationType ?? "—", p.daysUntilDisplay ?? p.displayDate ?? "—"]),
          },
        },
        forModel: `Live celebrations (${range}): ${items.length} people. ${items.slice(0, 10).map((p) => `${p.firstName} ${p.lastName} — ${p.celebrationType} ${p.daysUntilDisplay ?? p.displayDate ?? ""}`).join("; ") || "none"}. Contact details are only present when the caller's access permits them, and are not reproduced here.`,
      };
    },
  },
  {
    name: "getFinancialOverview",
    label: "Financial detail",
    description: "LIVE accounting detail: trial balance, cash flow, budgets, chart of accounts or vendors. Choose the report you need.",
    argsSpec: '{ "report": "balance|cashflow|budgets|accounts|vendors" }',
    anyOf: ["accounting.view"],
    module: "accounting",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["accounting.view"])) return deniedResult("getFinancialOverview");
      const report = typeof args.report === "string" ? args.report.trim() : "balance";
      let title = "Financial detail";
      let stats: { label: string; value: string }[] = [];
      let rows: (string | number)[][] = [];
      if (report === "cashflow") {
        const d = await reportCashFlow(ctx.user);
        title = "Cash flow";
        stats = [
          { label: "Opening", value: fmtN(d.openingCents ?? 0) },
          { label: "Closing", value: fmtN(d.closingCents ?? 0) },
          { label: "Net change", value: fmtN((d.closingCents ?? 0) - (d.openingCents ?? 0)) },
        ];
        rows = (d.months ?? []).map((m) => [m.month, fmtN(m.inflowsCents ?? 0), fmtN(m.outflowsCents ?? 0), fmtN(m.netCents ?? 0)]);
      } else if (report === "budgets") {
        const d = await getBudgets(ctx.user);
        title = `Budgets ${d.fiscalYear ?? ""}`;
        stats = [{ label: "Accounts", value: String(d.accounts?.length ?? 0) }, { label: "Budgets", value: String(d.budgets?.length ?? 0) }];
        rows = (d.budgets ?? []).slice(0, 20).map((b) => {
          const account = (d.accounts ?? []).find((a) => a.id === b.accountId);
          return [account?.name ?? b.accountId ?? "—", fmtN((b.monthly ?? []).reduce((a: number, x: number) => a + x, 0))];
        });
      } else if (report === "accounts") {
        const d = await listGlAccounts(ctx.user);
        title = "Chart of accounts";
        stats = [{ label: "Accounts", value: String((d.items ?? []).length) }];
        rows = (d.items ?? []).slice(0, 20).map((a) => [a.code ?? "—", a.name ?? "—", a.type ?? "—", fmtN(a.balanceCents ?? 0)]);
      } else if (report === "vendors") {
        const d = await listVendors(ctx.user);
        title = "Vendors";
        stats = [
          { label: "Vendors", value: String((d.items ?? []).length) },
          { label: "Open bills", value: String((d.items ?? []).reduce((a, v) => a + (v.openBillCount ?? 0), 0)) },
        ];
        rows = (d.items ?? []).slice(0, 20).map((v) => [v.name ?? "—", v.openBillCount ?? 0, fmtN(v.openTotalCents ?? 0)]);
      } else {
        const d = await reportTrialBalance(ctx.user);
        title = "Trial balance";
        stats = [
          { label: "Debits", value: fmtN(d.totalDebitsCents ?? 0) },
          { label: "Credits", value: fmtN(d.totalCreditsCents ?? 0) },
          { label: "Difference", value: fmtN(d.checkCents ?? 0) },
        ];
        rows = (d.items ?? []).slice(0, 20).map((a) => [a.code ?? "—", a.name ?? "—", fmtN(a.debitCents ?? 0), fmtN(a.creditCents ?? 0)]);
      }
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title,
          subtitle: "Live accounting data · read-only",
          stats,
          table: { columns: report === "cashflow" ? ["Month", "In", "Out", "Net"] : ["Item", "Detail", "Amount", "Other"], rows },
        },
        forModel: `Live ${title.toLowerCase()}: ${stats.map((s) => `${s.label} ${s.value}`).join("; ")}. Rows: ${rows.slice(0, 10).map((r2) => r2.join(" / ")).join("; ") || "none"}. Ground your answer in these figures — they were read from the ledger just now.`,
      };
    },
  },
  {
    name: "getFundsAndPledges",
    label: "Funds & pledges",
    description: "LIVE giving funds, year-to-date received per fund, pledge campaigns and (for finance roles) donation batches. Never includes individual donor records. Requires church-wide giving or accounting visibility.",
    argsSpec: '{} — no arguments',
    anyOf: ["giving.view.all", "accounting.view"],
    module: ["giving", "accounting"],
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["giving.view.all", "accounting.view"])) return deniedResult("getFundsAndPledges");
      const [funds, pledges] = await Promise.all([listFunds(ctx.user), listPledges(ctx.user, {})]);
      let batches: { name?: string; totalCents?: number; donationCount?: number; status?: string }[] = [];
      if (can(ctx.user, "giving.view.all")) {
        try { batches = (await listGivingBatches(ctx.user)).items as typeof batches; } catch { /* no batches */ }
      }
      const fItems = (funds.items ?? []) as { name?: string; receivedCentsYTD?: number; isActive?: boolean }[];
      const pItems = (pledges.items ?? []) as { campaign?: string; amountCents?: number; progressCents?: number; progressPct?: number; status?: string }[];
      const rows: (string | number)[][] = [
        ...fItems.slice(0, 12).map((f) => [`Fund: ${f.name ?? "—"}`, fmtN(f.receivedCentsYTD ?? 0), f.isActive ? "active" : "inactive"]),
        ...pItems.slice(0, 12).map((p) => [`Pledge: ${p.campaign ?? "—"}`, fmtN(p.progressCents ?? 0), `${p.progressPct ?? 0}%`]),
        ...batches.slice(0, 8).map((b) => [`Batch: ${b.name ?? "—"}`, fmtN(b.totalCents ?? 0), b.status ?? "—"]),
      ];
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title: "Funds & pledges",
          subtitle: "Live aggregates — no donor records",
          stats: [
            { label: "Funds", value: String(fItems.length) },
            { label: "Pledges", value: String(pItems.length) },
            { label: "YTD received", value: fmtN(fItems.reduce((a, f) => a + (f.receivedCentsYTD ?? 0), 0)) },
          ],
          table: { columns: ["Item", "Amount / progress", "State"], rows },
        },
        forModel: `Live giving aggregates: ${fItems.length} funds, ${pItems.length} pledges. Funds YTD: ${fItems.slice(0, 8).map((f) => `${f.name} ${fmtN(f.receivedCentsYTD ?? 0)}`).join("; ") || "none"}. Pledges: ${pItems.slice(0, 8).map((p) => `${p.campaign} ${fmtN(p.progressCents ?? 0)} of ${fmtN(p.amountCents ?? 0)} (${p.progressPct ?? 0}%)`).join("; ") || "none"}. Batches are included only for users with full giving visibility.`,
      };
    },
  },
  {
    name: "getCareCaseDetail",
    label: "Care case detail",
    description: "LIVE detail for one care case you are allowed to see: summary, stage, urgency, and notes only when your confidentiality tier permits. Case notes are never fabricated.",
    argsSpec: '{ "caseId": "<id>" }',
    anyOf: ["care.view"],
    module: "care",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["care.view"])) return deniedResult("getCareCaseDetail");
      const id = String(args.caseId ?? "").trim();
      if (!id) throw badRequest("caseId is required.");
      const d = await getCase(ctx.user, id, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined });
      const c = d.case as { person?: { name?: string }; type?: string; stage?: string; urgency?: string; status?: string; summary?: string };
      const notes = d.notesVisible ? (d.notes ?? []) : [];
      return {
        ok: true,
        rows: notes.length,
        card: {
          kind: "table",
          title: `Care case — ${c.person?.name ?? "person"}`,
          subtitle: `${c.type ?? "case"} · ${c.stage ?? "open"} · ${c.urgency ?? "normal"}`,
          stats: [
            { label: "Status", value: c.status ?? "—" },
            { label: "Notes visible", value: String(notes.length) },
          ],
          table: { columns: ["Note", "By", "When"], rows: notes.slice(0, 10).map((n) => [String(n.body ?? "").slice(0, 200), n.authorName ?? "—", dayStr(n.occurredAt)]) },
        },
        forModel: `Live care case for ${c.person?.name ?? "a person"}: type ${c.type ?? "—"}, stage ${c.stage ?? "—"}, urgency ${c.urgency ?? "—"}, status ${c.status ?? "—"}. Summary: ${String(c.summary ?? "none").slice(0, 400)}. ${d.notesVisible ? `Visible notes (${notes.length}): ${notes.slice(0, 5).map((n) => `${n.authorName}: ${String(n.body).slice(0, 200)}`).join(" | ") || "none"}.` : "Your confidentiality tier does not include these notes — do not imply you read them."} Be warm and pastoral; this is decision support, not a verdict about the person.`,
      };
    },
  },
  {
    name: "getFollowUpSuggestions",
    label: "Follow-up suggestions",
    description: "LIVE rule-based follow-up suggestions: guests not contacted, people absent 4+ weeks, birthdays this week and new people without a task.",
    argsSpec: "{} — no arguments",
    anyOf: ["people.edit"],
    module: "people",
    run: async (_args, ctx) => {
      if (!assertPerm(ctx, ["people.edit"])) return deniedResult("getFollowUpSuggestions");
      const r = await suggestFollowUps(ctx.user);
      const items = r.items ?? [];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "table",
          title: "Follow-up suggestions",
          subtitle: `${items.length} people · live rules`,
          table: {
            columns: ["Person", "Rule", "Why"],
            rows: items.slice(0, 20).map((s) => [`${s.firstName} ${s.lastName}`, s.rule.replace(/_/g, " "), s.reason ?? ""]),
          },
        },
        forModel: `Live follow-up suggestions (${items.length}): ${items.slice(0, 12).map((s) => `${s.firstName} ${s.lastName} — ${s.rule.replace(/_/g, " ")}: ${s.reason}`).join("; ") || "none"}. These are deterministic suggestions, not a judgement about anyone.`,
      };
    },
  },
  {
    name: "getCalendar",
    label: "Unified calendar",
    description: "LIVE calendar across events, meetings and serving for the next N days (default 14), limited to what your role can see.",
    argsSpec: '{ "days"?: 14 }',
    anyOf: ["events.view", "meetings.view", "schedule.view", "serving.view.own"],
    module: ["events", "meetings", "volunteers"],
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["events.view", "meetings.view", "schedule.view", "serving.view.own"])) return deniedResult("getCalendar");
      const days = Math.min(92, Math.max(1, Math.round(Number(args.days) || 14)));
      const items = await calendarRange(ctx.user, new Date(), addDays(new Date(), days));
      const rows = (items ?? []).slice(0, 40).map((i) => [i.kind, i.title ?? "—", dayStr(i.start), i.subtitle ?? "—"]);
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title: "Unified calendar",
          subtitle: `Next ${days} days · live`,
          stats: [
            { label: "Items", value: String(items.length) },
            { label: "Events", value: String(items.filter((i) => i.kind === "event").length) },
            { label: "Meetings", value: String(items.filter((i) => i.kind === "meeting").length) },
          ],
          table: { columns: ["Kind", "Title", "When", "Detail"], rows },
        },
        forModel: `Live calendar for the next ${days} days: ${items.length} items — ${items.filter((i) => i.kind === "event").length} events, ${items.filter((i) => i.kind === "meeting").length} meetings, ${items.filter((i) => i.kind === "serving").length} serving. ${items.slice(0, 10).map((i) => `${i.kind} ${i.title} on ${dayStr(i.start)}`).join("; ") || "nothing scheduled"}.`,
      };
    },
  },
  {
    name: "searchWorkspace",
    label: "Workspace search",
    description: "LIVE cross-module search for a person, group, event, meeting, document or gift by name. Each hit is individually permission-checked and privacy-masked by the underlying search service.",
    argsSpec: '{ "query": "at least 2 characters" }',
    anyOf: ["people.view", "groups.view", "events.view", "meetings.view", "documents.view", "giving.view.own"],
    module: ["people", "groups", "events", "meetings", "documents", "giving"],
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["people.view", "groups.view", "events.view", "meetings.view", "documents.view", "giving.view.own"])) return deniedResult("searchWorkspace");
      const q = String(args.query ?? "").trim();
      if (q.length < 2) throw badRequest("query must be at least 2 characters.");
      const rawHits = await globalSearch(ctx.user, q);
      // Same strict rule as the directory tools: non-staff cannot surface
      // another person through a cross-module search either.
      const hits = canLookUpOtherPeople(ctx.user)
        ? rawHits
        : (rawHits ?? []).filter((h) => h.type !== "person" || h.id === ctx.user.personId);
      const rows = (hits ?? []).map((h) => [h.type, h.title ?? "—", h.subtitle ?? "—", h.module ?? "—"]);
      return {
        ok: true,
        rows: rows.length,
        card: {
          kind: "table",
          title: `Search: ${q}`,
          subtitle: "Live, permission-filtered results",
          table: { columns: ["Type", "Title", "Detail", "Module"], rows },
        },
        forModel: `Live workspace search for "${q}": ${hits.length} visible hits — ${hits.map((h) => `${h.type} "${h.title}" (${h.module})`).join("; ") || "none"}. Results outside the user's access are omitted by the search service.`,
      };
    },
  },
  {
    name: "getServingOverview",
    label: "Serving & rota",
    description: "LIVE volunteer roles, upcoming serving plans, health/reliability and your own serving overview. Availability and conflict explanations remain manager-only.",
    argsSpec: '{ "view"?: "roles|plans|health|mine" }',
    anyOf: ["schedule.view", "serving.view.own", "schedule.assign", "serving.schedule.manage"],
    module: "volunteers",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["schedule.view", "serving.view.own", "schedule.assign", "serving.schedule.manage"])) return deniedResult("getServingOverview");
      const requested = typeof args.view === "string" ? args.view.trim() : "";
      const canRoster = canAny(ctx.user, ["schedule.view", "schedule.assign", "serving.schedule.manage"]);
      // READ-only volunteers get self-service only; whole-rota health/plans need
      // the roster grant (volunteers EDIT or higher in the matrix).
      if (!canRoster && requested !== "mine") return deniedResult("getServingOverview");
      const view = requested || (canRoster ? "plans" : "mine");
      let title = "Serving";
      let stats: { label: string; value: string }[] = [];
      let rows: (string | number)[][] = [];
      if (view === "roles") {
        const r = await listVolunteerRoles(ctx.user);
        title = "Volunteer roles";
        stats = [{ label: "Roles", value: String((r.items ?? []).length) }];
        rows = (r.items ?? []).slice(0, 20).map((x) => [x.name ?? "—", x.team ?? "—", x.isActive ? "active" : "inactive"]);
      } else if (view === "health") {
        const r = await volunteerHealth(ctx.user);
        title = "Volunteer health";
        stats = [{ label: "Volunteers", value: String((r.items ?? []).length) }];
        rows = (r.items ?? []).slice(0, 20).map((x) => [x.name ?? "—", x.servedLast90 ?? 0, x.noShows ?? 0, `${x.reliability ?? 0}%`]);
      } else if (view === "mine") {
        const r = await rota.myServingOverview(ctx.user);
        title = "Your serving overview";
        stats = [
          { label: "Status", value: r.config?.status ?? "—" },
          { label: "Blockouts", value: String((r.blockouts ?? []).length) },
          { label: "Roles", value: String((r.roles ?? []).length) },
        ];
        rows = (r.roles ?? []).map((x) => [x.name ?? "—", x.team ?? "—"]);
      } else {
        const r = await listVolunteerPlans(ctx.user, {});
        title = "Serving plans";
        stats = [
          { label: "Services", value: String((r.items ?? []).length) },
          { label: "Need attention", value: String((r.items ?? []).filter((x) => x.needsAttention).length) },
        ];
        rows = (r.items ?? []).slice(0, 20).map((x) => [x.eventName ?? "—", dayStr(x.startsAt), `${Math.round((x.fillRate ?? 0) * 100)}%`, x.needsAttention ? "attention" : "ok"]);
      }
      return {
        ok: true,
        rows: rows.length,
        card: { kind: "table", title, subtitle: "Live serving data", stats, table: { columns: ["Item", "Detail", "Value", "State"], rows } },
        forModel: `Live ${title.toLowerCase()}: ${stats.map((s) => `${s.label} ${s.value}`).join("; ")}. ${rows.slice(0, 10).map((r2) => r2.join(" / ")).join("; ") || "none"}. Ground your answer in these live figures.`,
      };
    },
  },
  {
    name: "getMyServingSchedule",
    label: "Your serving schedule",
    description: "The current user's own upcoming volunteer assignments. Always scoped to self.",
    argsSpec: "{} — no arguments",
    module: "volunteers",
    run: async (_args, ctx) => {
      if (!ctx.user.personId) return { ok: true, rows: 0, forModel: "The user has no linked person record, so there is no serving schedule." };
      const me = await getPortalMe(ctx.user);
      const items = (me.schedule ?? []) as { roleName?: string; eventName?: string; startsAt?: string | Date; status?: string }[];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "schedule",
          title: "Your serving schedule",
          subtitle: "Live, self-only",
          table: {
            columns: ["When", "Role", "Event", "Status"],
            rows: items.map((a) => [dayStr(a.startsAt), a.roleName ?? "—", a.eventName ?? "—", a.status ?? "—"]),
          },
        },
        forModel: `The user's live serving assignments: ${items.map((a) => `${a.roleName} at ${a.eventName ?? "event"} on ${dayStr(a.startsAt)} (${a.status})`).join("; ") || "none in the next 60 days"}.`,
      };
    },
  },
  {
    name: "whoIsFreeToServe",
    label: "Who's free to serve",
    description: "LIVE volunteer availability for a date, honoring blockouts, rest windows and monthly limits (deterministic rota engine).",
    argsSpec: '{ "date": "YYYY-MM-DD" }',
    anyOf: ["schedule.assign", "serving.schedule.manage"],
    module: "volunteers",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["schedule.assign", "serving.schedule.manage"])) return deniedResult("whoIsFreeToServe");
      const date = String(args.date ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('date must be "YYYY-MM-DD".');
      const res = await rota.whoIsFree(ctx.user, date);
      const items = res.items ?? [];
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "serving",
          title: `Availability — ${date}`,
          subtitle: `${items.filter((i) => i.available).length} of ${res.rosterSize ?? items.length} available`,
          table: {
            columns: ["Volunteer", "Roles", "Status"],
            rows: items.slice(0, 20).map((i) => [i.name ?? "—", i.roleNames?.join(", ") || "any", i.available ? "available" : i.reason ?? "unavailable"]),
          },
        },
        forModel: `Live rota availability on ${date}: ${items.map((i) => `${i.name} (${i.roleNames?.join("/") || "any role"}) — ${i.available ? "AVAILABLE" : i.reason ?? "unavailable"}`).join("; ") || "no roster volunteers configured"}. These are engine constraints, not opinions.`,
      };
    },
  },
  {
    name: "explainRotaSlot",
    label: "Explain rota slot",
    description: "Explain why a rota slot is unfilled or why a volunteer was/wasn't chosen — grounded strictly in real constraint data (blockouts, rest windows, limits, fairness).",
    argsSpec: '{ "eventId": "...", "roleId": "..." }',
    anyOf: ["schedule.assign", "serving.schedule.manage"],
    module: "volunteers",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["schedule.assign", "serving.schedule.manage"])) return deniedResult("explainRotaSlot");
      const eventId = String(args.eventId ?? "");
      const roleId = String(args.roleId ?? "");
      if (!eventId || !roleId) throw badRequest("eventId and roleId are required.");
      const x = await rota.explainSlot(ctx.user, eventId, roleId);
      const rows: (string | number)[][] = x.chosen
        ? [[x.chosen.name ?? "chosen", `last served ${x.chosen.daysSinceLastServed ?? "never"}, ${x.chosen.servesLast90 ?? 0}× in 90d, ${x.chosen.servesThisMonth ?? 0}/${x.chosen.maxTimesPerMonth ?? 0} this month`], ...(x.exclusions ?? []).map((e) => [e.name ?? "—", e.reason ?? "—"])]
        : (x.exclusions ?? []).map((e) => [e.name ?? "—", e.reason ?? "—"]);
      return {
        ok: true,
        rows: rows.length,
        card: { kind: "serving", title: `${x.roleName ?? "Role"} — ${x.eventName ?? "event"}`, subtitle: x.chosen ? "Filled" : "Unfilled", table: { columns: ["Volunteer", "Reason"], rows } },
        forModel: `Live rota explanation for "${x.roleName}" on "${x.eventName}": ${(x.facts ?? []).join(" ")} Summarize faithfully — do not invent reasons or names beyond this list.`,
      };
    },
  },
  {
    name: "getHouseholdFamily",
    label: "Family / household",
    description: "A person's household members, guardians, and dependents (same visibility rules as the People module's Family tab).",
    argsSpec: '{ "personId": "<id>" } — required',
    anyOf: ["people.view"],
    module: "people",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["people.view"])) return deniedResult("getHouseholdFamily");
      const personId = String(args.personId ?? "").trim();
      if (!personId) throw badRequest("personId is required.");
      // Household/guardian details about another member are staff-only here.
      if (personId !== ctx.user.personId && !canLookUpOtherPeople(ctx.user)) return deniedResult("getHouseholdFamily");
      const detail = await getPersonDetail(ctx.user, personId);
      const fam = detail.household;
      return {
        ok: true,
        rows: fam?.members.length ?? 0,
        card: fam
          ? {
              kind: "profile",
              title: fam.name,
              subtitle: "Household",
              table: { columns: ["Name", "Role"], rows: fam.members.map((m) => [m.name + (m.isThisPerson ? " (this person)" : ""), m.role]) },
            }
          : { kind: "profile", title: detail.person.firstName + " " + detail.person.lastName, subtitle: "No household on file" },
        forModel: `Household of ${detail.person.firstName} ${detail.person.lastName}: ${fam ? `${fam.name} — members: ${fam.members.map((m) => `${m.name} (${m.role})`).join(", ")}` : "no household on file"}. Guardians: ${detail.guardians.map((g) => `${g.name} (${g.relationshipType})`).join(", ") || "none"}. Dependents: ${detail.dependents.map((d) => `${d.name} (${d.relationshipType})`).join(", ") || "none"}.`,
      };
    },
  },
  {
    name: "getCareCaseSummary",
    label: "Care cases",
    description: "Summarize pastoral care cases the viewer's role can see (confidentiality tiers enforced by the Care module's own scoping). Never available to plain members.",
    argsSpec: '{ "personId"?: "<id>", "urgency"?: "low|normal|high|urgent", "status"?: "open|closed" }',
    anyOf: ["care.view"],
    module: "care",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["care.view"])) return deniedResult("getCareCaseSummary");
      const q: Record<string, string> = {};
      if (typeof args.personId === "string" && args.personId.trim()) q.personId = args.personId.trim();
      if (typeof args.urgency === "string" && args.urgency.trim()) q.urgency = args.urgency.trim();
      if (typeof args.status === "string" && args.status.trim()) q.status = args.status.trim();
      const rep = await listCases(ctx.user, q);
      // listCases has no personId parameter — apply the tool's filter here so
      // the model never receives cases for someone it did not ask about.
      const wanted = q.personId;
      const items = (wanted ? rep.items.filter((c) => c.person?.id === wanted) : rep.items).slice(0, 20);
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "care_cases",
          title: "Care cases",
          subtitle: `${items.length} shown · confidentiality tiers respected`,
          table: { columns: ["Person", "Type", "Urgency", "Status", "Opened"], rows: items.map((c) => [c.person.name, c.type, c.urgency, c.status, dayStr(c.openedAt)]) },
        },
        forModel: `Care cases visible to this viewer: ${items.map((c) => `${c.person.name} — ${c.type}, urgency ${c.urgency}, ${c.status} (opened ${dayStr(c.openedAt)})`).join("; ") || "none"}. NOTE: case notes and pastors-tier details are not exposed through this tool.`,
      };
    },
  },
  {
    name: "createCareReferral",
    label: "Create care referral",
    description: "Open a pastoral care case for a person (follow-up flag with a note). Use for staff-flagged concerns. For safeguarding emergencies the platform escalates automatically.",
    argsSpec: '{ "personId": "<id>", "note": "what was observed", "urgency"?: "low|normal|high|urgent" }',
    anyOf: ["care.create"],
    module: "care",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["care.create"])) return deniedResult("createCareReferral");
      const personId = String(args.personId ?? "").trim();
      const note = String(args.note ?? "").trim();
      if (!personId || !note) throw badRequest("personId and note are required.");
      const urgency = ["low", "normal", "high", "urgent"].includes(String(args.urgency)) ? String(args.urgency) : "normal";
      const person = await db.person.findFirst({ where: { id: personId, orgId: ctx.user.orgId, deletedAt: null } });
      if (!person) throw notFound("Person not found.");
      const c = await createCase(
        ctx.user,
        { personId, type: "follow_up", summary: note.slice(0, 500), urgency, confidentialityTier: "staff" },
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      );
      return {
        ok: true,
        rows: 1,
        forModel: `Care referral created: case ${c.id} for ${c.person.name} (follow-up, urgency ${c.urgency}, tier ${c.confidentialityTier}). The care team will see it in the Care module.`,
      };
    },
  },
  {
    name: "bibleLookup",
    label: "Bible lookup",
    description: "Fetch EXACT scripture text for a reference (e.g. 'Romans 8:28') or topic (e.g. 'anxiety') from the local World English Bible dataset. Quote results verbatim with the citation.",
    argsSpec: '{ "reference_or_topic": "John 3:16" } — required',
    run: async (args) => {
      const q = String(args.reference_or_topic ?? args.reference ?? args.topic ?? "").trim();
      if (!q) throw badRequest("reference_or_topic is required.");
      const hit = lookup(q);
      if (!hit) {
        return {
          ok: false,
          rows: 0,
          forModel: `No exact text for "${q}" in the verified local dataset. Discuss the topic from general knowledge WITHOUT presenting remembered text as a direct quotation, cite the reference (Book Chapter:Verse), and encourage looking it up in a printed Bible or app.`,
        };
      }
      return {
        ok: true,
        rows: 1,
        forModel: `Verified scripture text for ${hit.reference} (WEB, public domain): "${hit.text}" Quote this passage naturally in your answer, cite the reference (Book Chapter:Verse) and note the translation is WEB. Do not include any bracketed tool names or the words "EXACT TEXT" in your reply.`,
      };
    },
  },
  {
    name: "getUpcomingEvents",
    label: "Upcoming events",
    description: "Upcoming events and services for the next N days (default 14).",
    argsSpec: '{ "days"?: 14 }',
    anyOf: ["events.view"],
    module: "events",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["events.view"])) return deniedResult("getUpcomingEvents");
      const days = Math.min(90, Math.max(1, Math.round(Number(args.days) || 14)));
      const from = ymd(new Date());
      const to = ymd(addDays(new Date(), days));
      const rep = await listEvents(ctx.user, { from, to });
      const items = (rep.items ?? []).slice(0, 12);
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "events",
          title: "Upcoming events",
          subtitle: `Next ${days} days`,
          table: { columns: ["Event", "When", "Status"], rows: items.map((e) => [e.name, `${dayStr(e.startsAt)} ${new Date(e.startsAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`, e.status]) },
        },
        forModel: `Upcoming events (next ${days} days): ${items.map((e) => `${e.name} on ${dayStr(e.startsAt)} at ${new Date(e.startsAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} (${e.status})`).join("; ") || "none scheduled"}.`,
      };
    },
  },
  // getMyServingSchedule — commented out (Volunteers module disabled; uncomment to re-enable)
  // {
  //   name: "getMyServingSchedule",
  //   label: "Your serving schedule",
  //   description: "The current user's own upcoming volunteer assignments (next 60 days). Always scoped to self.",
  //   argsSpec: "{} — no arguments",
  //   run: async (_args, ctx) => {
  //     if (!ctx.user.personId) return { ok: true, rows: 0, forModel: "The user has no linked person record, so there is no serving schedule." };
  //     const me = await getPortalMe(ctx.user);
  //     const items = me.schedule ?? [];
  //     return {
  //       ok: true,
  //       rows: items.length,
  //       card: {
  //         kind: "schedule",
  //         title: "My serving schedule",
  //         subtitle: "Next 60 days",
  //         table: { columns: ["When", "Role", "Event", "Status"], rows: items.map((a) => [`${dayStr(a.startsAt)} ${new Date(a.startsAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`, a.roleName, a.eventName ?? "—", a.status]) },
  //       },
  //       forModel: `The user's upcoming serving assignments: ${items.map((a) => `${a.roleName} at ${a.eventName ?? "event"} on ${dayStr(a.startsAt)} (${a.status})`).join("; ") || "none in the next 60 days"}.`,
  //     };
  //   },
  // },
  {
    name: "getBillsDue",
    label: "Bills due",
    description: "Open vendor bills due within the next N days (default 7), or already overdue.",
    argsSpec: '{ "days"?: 7 }',
    anyOf: ["accounting.view"],
    module: "accounting",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["accounting.view"])) return deniedResult("getBillsDue");
      const days = Math.min(90, Math.max(1, Math.round(Number(args.days) || 7)));
      const rep = await listBills(ctx.user);
      const horizon = addDays(new Date(), days);
      const items = rep.items
        .filter((b) => b.status === "open" && b.balanceCents > 0 && new Date(b.dueDate) <= horizon)
        .slice(0, 12);
      const total = items.reduce((a, b) => a + b.balanceCents, 0);
      return {
        ok: true,
        rows: items.length,
        card: {
          kind: "bills",
          title: "Bills due",
          subtitle: `Open bills due within ${days} day${days === 1 ? "" : "s"}`,
          stats: [{ label: "Total due", value: fmtN(total) }],
          table: { columns: ["Vendor", "Due", "Balance", "Status"], rows: items.map((b) => [b.vendor.name, dayStr(b.dueDate), fmtN(b.balanceCents), new Date(b.dueDate) < new Date() ? "overdue" : "upcoming"]) },
          csv: { name: "bills-due", columns: ["Vendor", "Due date", "Balance (NGN)"], rows: items.map((b) => [b.vendor.name, ymd(new Date(b.dueDate)), (b.balanceCents / 100).toFixed(2)]) },
        },
        forModel: `Bills due within ${days} days: ${items.map((b) => `${b.vendor.name} ${money(b.balanceCents)} due ${dayStr(b.dueDate)}${new Date(b.dueDate) < new Date() ? " (OVERDUE)" : ""}`).join("; ") || "none — all clear"}. Total: ${money(total)}.`,
      };
    },
  },

  // ═══ “AI Beyond the Chat” tools (same registration + permission-filter pattern) ═══
  {
    name: "explainRiskFlag",
    label: "Explain care flag",
    description: "Explain WHY a Care Radar flag exists: the exact signals, counts and thresholds that triggered it (deterministic — never a guess). Use before reaching out pastorally.",
    argsSpec: '{ "flagId": "..." }',
    anyOf: ["care.risk.view.all", "care.risk.view"],
    module: "care",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["care.risk.view.all", "care.risk.view"])) return deniedResult("explainRiskFlag");
      const flagId = String(args.flagId ?? "");
      if (!flagId) throw badRequest("flagId is required.");
      const data = await risk.loadFlagForExplanation(ctx.user, flagId);
      return {
        ok: true,
        rows: data.signals.length,
        card: {
          kind: "risk_flag",
          title: `Care Radar — ${data.level} flag`,
          subtitle: data.explanation,
          table: {
            columns: ["Signal", "Severity", "Reasoning"],
            rows: data.signals.map((s) => [s.type.replace(/_/g, " "), s.severity === 3 ? "urgent" : s.severity === 2 ? "elevated" : "watch", s.detailRestricted ?? s.detail]),
          },
        },
        forModel: `Deterministic Care Radar explanation (ground truth — do not add or soften facts): ${data.explanation} Present this warmly and pastorally; this is decision-support for a human, not a verdict about the person.`,
      };
    },
  },
  {
    name: "generateBoardReport",
    label: "Generate board report",
    description: "Generate a permission-scoped board/trustee report PDF (quarterly_trustee | annual_agm | financial_summary) for a period. Report data can never exceed what the requester may already see — aggregates only.",
    argsSpec: '{ "templateType": "quarterly_trustee", "periodStart": "YYYY-MM-DD", "periodEnd": "YYYY-MM-DD" }',
    anyOf: ["reports.board.generate"],
    module: "reports",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["reports.board.generate"])) return deniedResult("generateBoardReport");
      const periodStart = String(args.periodStart ?? "");
      const periodEnd = String(args.periodEnd ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
        throw badRequest('periodStart and periodEnd must be "YYYY-MM-DD" dates.');
      }
      const templateType = String(args.templateType ?? "quarterly_trustee");
      if (!(boardreport.BOARD_REPORT_TYPES as readonly string[]).includes(templateType)) {
        throw badRequest(`templateType must be one of: ${boardreport.BOARD_REPORT_TYPES.join(" | ")}.`);
      }
      const result = await boardreport.generateBoardReport(
        ctx.user,
        { templateType: templateType as (typeof boardreport.BOARD_REPORT_TYPES)[number], periodStart, periodEnd, source: "chat" },
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      );
      return {
        ok: true,
        rows: result.sections.length,
        card: {
          kind: "board_report",
          title: result.templateName,
          subtitle: `${periodStart} → ${periodEnd} · AI-assisted draft — review before circulation · aggregate-only`,
          stats: [{ label: "Sections", value: String(result.sections.length) }, { label: "Status", value: "Ready" }],
          table: { columns: ["Included section", ""], rows: result.sections.map((s) => [s, ""]) },
        },
        forModel: `Board report generated (id ${result.id}). Included sections: ${result.sections.join(", ")}. Scope notes: ${result.scopeNotes.join(" | ") || "none"}. Download link for the user: ${result.downloadUrl} (relative to /api/v1). Remind the user the report is AI-assisted and aggregate-only, and to review before sharing with trustees.`,
      };
    },
  },
  {
    name: "generateSermonDraft",
    label: "Draft a sermon",
    description: "Create a sermon with an AI draft outline, curated cross-references, illustration prompts and worship songs matched from the REAL church song library (songs are never invented). Human edits and approves everything.",
    argsSpec: '{ "title": "...", "theme": "...", "scriptureRef": "...", "lengthMinutes"?: 35, "audienceNotes"?: "..." }',
    anyOf: ["sermon.create"],
    module: "sermons",
    run: async (args, ctx) => {
      if (!assertPerm(ctx, ["sermon.create"])) return deniedResult("generateSermonDraft");
      const theme = String(args.theme ?? args.title ?? "").slice(0, 200);
      if (!theme) throw badRequest("A theme or title is required.");
      const title = String(args.title ?? theme).slice(0, 200);
      const created = await sermon.upsertSermon(
        ctx.user,
        { title, theme, primaryScriptureRef: args.scriptureRef ? String(args.scriptureRef).slice(0, 120) : undefined },
        {},
      );
      const gen = await sermon.generateDraft(
        ctx.user,
        created.id!,
        {
          theme,
          scriptureRef: args.scriptureRef ? String(args.scriptureRef) : undefined,
          lengthMinutes: Number(args.lengthMinutes) || 35,
          audienceNotes: args.audienceNotes ? String(args.audienceNotes).slice(0, 500) : undefined,
          sections: ["outline", "crossRefs", "illustrations", "songs"],
        },
        {},
      );
      return {
        ok: true,
        rows: (gen.outline?.points.length ?? 0) + gen.songs.length,
        card: {
          kind: "sermon_draft",
          title: `Draft v${gen.versionNumber} — ${gen.outline?.bigIdea || theme}`,
          subtitle: gen.outline ? `${gen.outline.points.length} points · ready for your edits in Sermon Studio` : "Open Sermon Studio to edit",
          table: {
            columns: ["Section", "Detail"],
            rows: [
              ["Big idea", gen.outline?.bigIdea ?? "—"],
              ...((gen.outline?.points ?? []).map((p, i) => [`${i + 1}. ${p.title}`, [p.scripture, ...p.subpoints].filter(Boolean).join(" — ")]) as (string | number)[][]),
              ...gen.songs.slice(0, 4).map((s) => [`♪ ${s.title}`, s.matchReason] as (string | number)[]),
            ],
          },
        },
        forModel: `A sermon "${title}" (id ${created.id}) was created with AI draft v${gen.versionNumber}. Big idea: ${gen.outline?.bigIdea ?? "—"}. Points: ${(gen.outline?.points ?? []).map((p, i) => `${i + 1}) ${p.title}`).join(" ")}. Songs matched from the real library: ${gen.songs.map((s) => s.title).join(", ") || "none"}. Direct the user to Sermon Studio to edit, regenerate sections, or export preaching notes. Emphasize it is a draft for their review — never preach it unreviewed.`,
      };
    },
  },
  // whoIsFreeToServe + explainAssignmentConflict — commented out (Volunteers module disabled; uncomment to re-enable)
  // {
  //   name: "whoIsFreeToServe",
  //   label: "Who's free to serve",
  //   description: "List which volunteers are available to serve on a date, honoring blockouts, rest windows and monthly limits (deterministic — real constraint data).",
  //   argsSpec: '{ "date": "YYYY-MM-DD" }',
  //   anyOf: ["schedule.assign", "serving.schedule.manage"],
  //   module: "volunteers",
  //   run: async (args, ctx) => {
  //     if (!assertPerm(ctx, ["schedule.assign", "serving.schedule.manage"])) return deniedResult("whoIsFreeToServe");
  //     const date = String(args.date ?? "");
  //     if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('date must be "YYYY-MM-DD".');
  //     const res = await rota.whoIsFree(ctx.user, date);
  //     return {
  //       ok: true,
  //       rows: res.items.length,
  //       card: {
  //         kind: "serving",
  //         title: `Availability — ${date}`,
  //         subtitle: `${res.items.filter((i) => i.available).length} of ${res.rosterSize} roster volunteers available`,
  //         table: {
  //           columns: ["Volunteer", "Roles", "Status"],
  //           rows: res.items.map((i) => [i.name, i.roleNames.join(", ") || "any", i.available ? "available" : i.reason]),
  //         },
  //       },
  //       forModel: `Availability on ${date} (ground truth from the serving engine): ${res.items.map((i) => `${i.name} (${i.roleNames.join("/") || "any role"}) — ${i.available ? "AVAILABLE" : i.reason}`).join("; ") || "no roster volunteers configured yet"}.`,
  //     };
  //   },
  // },
  // {
  //   name: "explainAssignmentConflict",
  //   label: "Explain rota slot",
  //   description: "Explain why a rota slot is unfilled or why a specific volunteer was/wasn't chosen — grounded strictly in the scheduling engine's constraint data (blockouts, rest windows, monthly limits, fairness).",
  //   argsSpec: '{ "eventId": "...", "roleId": "..." }',
  //   anyOf: ["schedule.assign", "serving.schedule.manage"],
  //   module: "volunteers",
  //   run: async (args, ctx) => {
  //     if (!assertPerm(ctx, ["schedule.assign", "serving.schedule.manage"])) return deniedResult("explainAssignmentConflict");
  //     const eventId = String(args.eventId ?? "");
  //     const roleId = String(args.roleId ?? "");
  //     if (!eventId || !roleId) throw badRequest("eventId and roleId are required.");
  //     const ex = await rota.explainSlot(ctx.user.orgId, eventId, roleId);
  //     return {
  //       ok: true,
  //       rows: ex.exclusions.length,
  //       card: {
  //         kind: "serving",
  //         title: `${ex.roleName} — ${ex.eventName}`,
  //         subtitle: ex.status === "filled" && ex.chosen ? `Assigned: ${ex.chosen.name}` : "Unfilled slot",
  //         table: {
  //           columns: ["Volunteer", "Why not chosen"],
  //           rows: ex.status === "filled" && ex.chosen
  //             ? [[ex.chosen.name, `chosen — last served ${ex.chosen.daysSinceLastServed ?? "never"}, ${ex.chosen.servesLast90}× in 90d, ${ex.chosen.servesThisMonth}/${ex.chosen.maxTimesPerMonth} this month`], ...ex.exclusions.map((e) => [e.name, e.reason] as (string | number)[])]
  //             : ex.exclusions.map((e) => [e.name, e.reason] as (string | number)[]),
  //         },
  //       },
  //       forModel: `Ground truth from the scheduling engine for role "${ex.roleName}" on "${ex.eventName}": ${ex.facts.join(" ")} Summarize this faithfully — do not invent reasons or names beyond this list.`,
  //     };
  //   },
  // },
];

export function toolByName(name: string): AiToolDef | undefined {
  return AI_TOOLS.find((t) => t.name === name);
}

/**
 * Strip tool-marker echoes ("[bibleLookup]", "[getMyGivingSummary]:", …) out
 * of an assistant reply. Models occasionally paste the bracketed tool name
 * into prose when quoting tool context; these markers are internal plumbing
 * and must never reach the user. Only tokens matching a REAL tool name are
 * removed — legitimate bracketed text like "[optional]" survives.
 */
export function stripToolMarkers(text: string): string {
  if (!text) return text;
  const names = AI_TOOLS.map((t) => t.name);
  if (!names.length) return text;
  const pattern = new RegExp(`\\[\\s*(${names.join("|")})\\s*\\]\\s*`, "gi");
  return text
    .replace(pattern, "")
    .replace(/\n{3,}/g, "\n\n") // collapse gaps left behind by removed markers
    .trimStart();
}

/**
 * Permission-filtered tool catalog — called BEFORE the LLM ever sees the tool
 * list. A member's schema does not contain getGivingSummary AT ALL (not just
 * rejected: absent), which shrinks hallucination/jailbreak surface.
 */
export function filterToolsFor(user: SessionUser): AiToolDef[] {
  // strict matrix obedience + permission keys — BOTH gates must pass
  return AI_TOOLS.filter((t) => matrixAllows(user, t.module) && (!t.anyOf?.length || canAny(user, t.anyOf)));
}

export function toolCatalogLines(tools: AiToolDef[]): string[] {
  return tools.map((t) => `${t.name}(${t.argsSpec}) — ${t.description}`);
}

/** Public-safe list for the client UI (transparency chips + suggested prompts). */
export function toolInfosFor(user: SessionUser): { name: string; label: string; description: string }[] {
  return filterToolsFor(user).map((t) => ({ name: t.name, label: t.label, description: t.description }));
}

/** Execute one tool request with full defense-in-depth. */
export async function executeTool(name: string, rawArgs: unknown, ctx: AiToolContext): Promise<AiToolResult & { toolName: string }> {
  const tool = toolByName(name);
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  if (!tool) {
    return { toolName: name, ok: false, rows: 0, forModel: `Tool "${name}" does not exist. Tell the user you cannot do that.` };
  }
  let result: AiToolResult;
  let permOk = true;
  if (!matrixAllows(ctx.user, tool.module)) {
    // matrix ceiling: module OFF for this user → denied even with a legacy key
    permOk = false;
    result = deniedResult(name);
  } else if (tool.anyOf?.length && !canAny(ctx.user, tool.anyOf)) {
    permOk = false;
    result = deniedResult(name);
  } else {
    try {
      result = await tool.run(args, ctx);
    } catch (err) {
      result = { ok: false, rows: 0, forModel: `The tool failed: ${err instanceof Error ? err.message : "unknown error"}. Apologize briefly and suggest the user retry or check the module directly.` };
    }
  }
  // compliance audit — every execution, allowed or denied
  await db.aiToolAuditLog.create({
    data: {
      orgId: ctx.user.orgId,
      conversationId: ctx.conversationId,
      userId: ctx.user.userId,
      toolName: name,
      arguments: JSON.stringify(args).slice(0, 2000),
      permissionCheckResult: permOk,
      rowsReturned: result.rows ?? 0,
    },
  }).catch(() => {});
  // Stamp every freshly executed result so the chat UI can tell a live lookup
  // from a card replayed from an older conversation.
  if (result.card) result.card.fetchedAt = new Date().toISOString();
  return { ...result, toolName: name };
}

/** Role-aware suggested prompts for the empty-conversation state. */
export function suggestedPromptsFor(user: SessionUser): string[] {
  const prompts: string[] = [];
  if (can(user, "giving.view.own")) prompts.push("How much have I given this year?");
  if (canAny(user, ["accounting.view", "giving.view.all"])) {
    prompts.push("Generate this month's fund balance report");
    prompts.push("Any bills due this week?");
  }
  if (can(user, "reports.view") || can(user, "assets.view") || can(user, "events.view")) {
    prompts.push("Give me a live snapshot of the church right now");
  }
  if (can(user, "assets.view")) {
    prompts.push("Which assets need attention?");
    prompts.push("Are any room or vehicle bookings waiting for approval?");
  }
  if (can(user, "reports.view")) {
    prompts.push("Summarize attendance trends this quarter");
    prompts.push("How are our groups doing, and who needs follow-up?");
  }
  if (can(user, "giving.view.all")) prompts.push("Show the giving trend for the last 6 months");
  if (can(user, "events.view")) prompts.push("What's coming up on the church calendar?");
  if (can(user, "checkin.view")) prompts.push("Which check-in sessions are open right now?");
  if (can(user, "pipeline.view")) prompts.push("Who is stalled in the follow-up pipeline?");
  if (can(user, "documents.view")) prompts.push("Find our policy documents");
  if (can(user, "meetings.view")) prompts.push("What meetings are coming up?");
  if (can(user, "celebrations.view")) prompts.push("Any birthdays or anniversaries this week?");
  prompts.push("What does the Bible say about anxiety?");
  prompts.push("I'm going through a hard season, can we talk?");
  return prompts.slice(0, 6);
}
