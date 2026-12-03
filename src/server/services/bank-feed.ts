import { db } from "@/server/db";
import { audit, j } from "@/server/audit";
import { badRequest, notFound } from "@/server/http";
import type { SessionUser } from "@/server/permissions";
import { importBankStatement } from "@/server/services/accounting";

/**
 * Bank feeds + smart reconciliation.
 *
 * Feed sources: a configured BANK_FEED_URL (+ optional BANK_FEED_TOKEN)
 * returning { transactions: [{ date, description, amount }] }, or a built-in
 * demo feed derived from the church's own unreconciled book entries so the
 * workflow is testable without bank credentials. Imports reuse the existing
 * idempotent statement importer.
 */

const HIGH = 0.8;
const MEDIUM = 0.5;

function assertManage(user: SessionUser) {
  if (!user.permissions.includes("accounting.manage") && !user.permissions.includes("*")) {
    throw badRequest("Bank feeds require accounting.manage.");
  }
}

function tokens(text: string | null): Set<string> {
  return new Set(
    String(text ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 3 && !["transfer", "payment", "the", "for", "bank", "naira"].includes(t)),
  );
}

function similarity(a: string | null, b: string | null): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / Math.min(x.size, y.size);
}

/** Candidate GL entries for a bank account, excluding entries already used. */
async function bookEntries(orgId: string, glAccountId: string | null) {
  if (!glAccountId) return [];
  const [lines, used] = await Promise.all([
    db.journalLine.findMany({
      where: { orgId, accountId: glAccountId, journalEntry: { reversedByEntryId: null } },
      include: { journalEntry: { select: { id: true, entryDate: true, memo: true } } },
      take: 3000,
    }),
    db.bankTransaction.findMany({
      where: { orgId, matchedJournalEntryId: { not: null } },
      select: { matchedJournalEntryId: true },
    }),
  ]);
  const usedIds = new Set(used.map((u) => u.matchedJournalEntryId));
  const agg = new Map<string, { entryId: string; entryDate: Date; memo: string | null; amountCents: number }>();
  for (const l of lines) {
    if (usedIds.has(l.journalEntryId)) continue;
    const amount = l.debitCents - l.creditCents;
    if (!amount) continue;
    const row = agg.get(l.journalEntryId) ?? {
      entryId: l.journalEntryId,
      entryDate: l.journalEntry.entryDate,
      memo: l.journalEntry.memo,
      amountCents: 0,
    };
    row.amountCents += amount;
    agg.set(l.journalEntryId, row);
  }
  return [...agg.values()];
}

export interface MatchSuggestion {
  transactionId: string;
  entryId: string;
  amountCents: number;
  description: string | null;
  memo: string | null;
  entryDate: string;
  confidence: number;
  tier: "high" | "medium";
  reasons: string[];
}

export async function previewMatches(user: SessionUser, bankAccountId: string) {
  if (!user.permissions.includes("accounting.view") && !user.permissions.includes("*")) {
    throw badRequest("Bank reconciliation requires accounting.view.");
  }
  const bank = await db.bankAccount.findFirst({ where: { id: bankAccountId, orgId: user.orgId } });
  if (!bank) throw notFound("Bank account not found.");
  const [txns, entries] = await Promise.all([
    db.bankTransaction.findMany({
      where: { orgId: user.orgId, bankAccountId, reconciled: false },
      orderBy: { postedDate: "desc" },
      take: 300,
    }),
    bookEntries(user.orgId, bank.glAccountId),
  ]);
  const byAmount = new Map<number, typeof entries>();
  for (const e of entries) byAmount.set(e.amountCents, [...(byAmount.get(e.amountCents) ?? []), e]);

  const suggestions: MatchSuggestion[] = [];
  for (const t of txns) {
    const candidates = byAmount.get(t.amountCents) ?? [];
    const scored = candidates.map((e) => {
      const days = Math.abs(e.entryDate.getTime() - t.postedDate.getTime()) / 86_400_000;
      const sim = similarity(t.description, e.memo);
      let score = 0.2; // same amount (bucketed)
      const reasons = ["exact amount"];
      if (days <= 2) { score += 0.35; reasons.push("within 2 days"); }
      else if (days <= 5) { score += 0.22; reasons.push("within 5 days"); }
      else if (days <= 12) { score += 0.08; reasons.push("within 12 days"); }
      if (sim >= 0.5) { score += 0.4; reasons.push("strong memo match"); }
      else if (sim > 0) { score += 0.2; reasons.push("memo overlap"); }
      if (String(t.description ?? "").toLowerCase() === String(e.memo ?? "").toLowerCase() && t.description) {
        score += 0.15; reasons.push("identical description");
      }
      return { e, score: Math.min(1, score), reasons };
    }).filter((s) => s.score >= MEDIUM).sort((a, b) => b.score - a.score);

    for (const { e, score, reasons } of scored.slice(0, 3)) {
      suggestions.push({
        transactionId: t.id,
        entryId: e.entryId,
        amountCents: t.amountCents,
        description: t.description,
        memo: e.memo,
        entryDate: e.entryDate.toISOString(),
        confidence: Math.round(score * 100) / 100,
        tier: score >= HIGH ? "high" : "medium",
        reasons,
      });
    }
  }
  return {
    accountId: bank.id,
    unreconciled: txns.length,
    high: suggestions.filter((s) => s.tier === "high").length,
    suggestions,
  };
}

/** Apply only high-confidence suggestions (one GL entry can be used once). */
export async function smartAutoMatch(user: SessionUser, bankAccountId: string, meta: { ip?: string; userAgent?: string }) {
  assertManage(user);
  const preview = await previewMatches(user, bankAccountId);
  const usedTxns = new Set<string>();
  const usedEntries = new Set<string>();
  let matched = 0;
  for (const s of preview.suggestions) {
    if (s.tier !== "high" || usedTxns.has(s.transactionId) || usedEntries.has(s.entryId)) continue;
    await db.bankTransaction.update({
      where: { id: s.transactionId },
      data: { matchedJournalEntryId: s.entryId, reconciled: true },
    });
    usedTxns.add(s.transactionId);
    usedEntries.add(s.entryId);
    matched++;
  }
  await audit({
    orgId: user.orgId, actor: user, action: "bank.automatch.smart",
    entityType: "bank_account", entityId: bankAccountId,
    after: { matched, considered: preview.unreconciled, suggestions: preview.suggestions.length },
    ip: meta.ip, userAgent: meta.userAgent,
  });
  return { matched, considered: preview.unreconciled, review: preview.suggestions.filter((s) => s.tier === "medium") };
}

/** Pull the latest transactions from the configured feed (or demo mirror of
 *  the book) and import them through the idempotent statement importer. */
export async function syncBankFeed(
  user: SessionUser,
  bankAccountId: string,
  meta: { ip?: string; userAgent?: string },
) {
  assertManage(user);
  const bank = await db.bankAccount.findFirst({ where: { id: bankAccountId, orgId: user.orgId } });
  if (!bank) throw notFound("Bank account not found.");

  let csv: string;
  let mode: "api" | "demo";
  const url = process.env.BANK_FEED_URL;
  if (url) {
    mode = "api";
    const res = await fetch(url, {
      headers: {
        ...(process.env.BANK_FEED_TOKEN ? { authorization: `Bearer ${process.env.BANK_FEED_TOKEN}` } : {}),
        "x-org-id": user.orgId,
      },
    });
    if (!res.ok) throw badRequest(`The bank feed returned ${res.status}.`);
    const data = await res.json() as { transactions?: { date: string; description?: string; amount?: number }[] };
    const rows = data.transactions ?? [];
    csv = ["date,description,amount", ...rows.map((r) => `${JSON.stringify(r.date)},${JSON.stringify(r.description ?? "Bank transaction")},${r.amount ?? 0}`)].join("\n");
  } else {
    mode = "demo";
    const entries = await bookEntries(user.orgId, bank.glAccountId);
    if (!entries.length) throw badRequest("No book entries to mirror. Record or post some transactions first.");
    // A demo bank statement: real book amounts with a 1–3 day settlement lag
    // and a plain-language description based on the memo.
    csv = ["date,description,amount", ...entries.slice(0, 200).map((e, i) => {
      const posted = new Date(e.entryDate.getTime() + ((i % 3) + 1) * 86_400_000);
      const desc = e.memo?.trim() || "Bank activity";
      return `${posted.toISOString().slice(0, 10)},${JSON.stringify(desc)},${(e.amountCents / 100).toFixed(2)}`;
    })].join("\n");
  }

  const result = await importBankStatement(user, bankAccountId, csv, meta);
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { settings: true } });
  const settings = j<Record<string, unknown>>(org?.settings, {});
  const feeds = j<Record<string, unknown>>(settings.bankFeeds as string | null, {});
  feeds[bankAccountId] = { mode, lastSyncAt: new Date().toISOString(), imported: result.imported };
  await db.organization.update({
    where: { id: user.orgId },
    data: { settings: JSON.stringify({ ...settings, bankFeeds: feeds }) },
  });
  await audit({
    orgId: user.orgId, actor: user, action: "bank.feed.sync", entityType: "bank_account", entityId: bankAccountId,
    after: { mode, imported: result.imported }, ip: meta.ip, userAgent: meta.userAgent,
  });
  return { ...result, mode, at: new Date().toISOString() };
}
