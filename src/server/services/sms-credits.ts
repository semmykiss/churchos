import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, forbidden } from "@/server/http";
import { CHANNEL_SEND_PERMISSION } from "@/server/permissions";
import type { SessionUser } from "@/server/permissions";

/**
 * SMS credit ledger (backend only) — append-only, like the giving ledger.
 * One credit = one 160-char GSM-7 segment (Unicode/UCS-2 bodies bill at the
 * 70-char rate, 67 per multipart segment — standard SMS economics). `grant`
 * stamps balanceAfter so the balance is auditable without replaying sums.
 */

const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑܧ¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€"; // billed as 2 chars (escape prefix)

/** Segments a body would bill at. GSM-7 → 160/153; anything else (UCS-2) → 70/67. */
export function smsSegments(body: string): number {
  if (!body) return 0;
  let gsm = true;
  for (const ch of body) {
    if (!GSM7.includes(ch) && !GSM7_EXT.includes(ch)) {
      gsm = false;
      break;
    }
  }
  if (gsm) {
    // escape-prefixed chars count double
    const len = [...body].reduce((n, ch) => n + (GSM7_EXT.includes(ch) ? 2 : 1), 0);
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }
  return [...body].length <= 70 ? 1 : Math.ceil([...body].length / 67);
}

/** Current balance = balanceAfter of the newest ledger row (0 when empty). */
export async function creditBalance(orgId: string): Promise<number> {
  const latest = await db.smsCreditLedger.findFirst({
    where: { orgId },
    orderBy: { createdAt: "desc" },
    select: { balanceAfter: true },
  });
  return latest?.balanceAfter ?? 0;
}

/**
 * Demo bootstrap: brand-new orgs start with 500 credits so the cascade is
 * exercisable before a real top-up. Idempotent (only when the ledger is
 * empty), append-only like every other row.
 */
export async function ensureSeedCredits(orgId: string): Promise<void> {
  const any = await db.smsCreditLedger.findFirst({ where: { orgId }, select: { id: true } });
  if (any) return;
  await db.smsCreditLedger.create({
    data: {
      orgId,
      delta: 500,
      reason: "grant_promo",
      balanceAfter: 500,
      createdByName: "System (welcome grant)",
    },
  });
}

async function appendRow(input: {
  orgId: string;
  delta: number;
  reason: string;
  refType?: string;
  refId?: string;
  user?: SessionUser | null;
}) {
  // serialize balance math under a transaction to keep balanceAfter honest
  const row = await db.$transaction(async (tx) => {
    const latest = await tx.smsCreditLedger.findFirst({
      where: { orgId: input.orgId },
      orderBy: { createdAt: "desc" },
      select: { balanceAfter: true },
    });
    const balanceAfter = (latest?.balanceAfter ?? 0) + input.delta;
    if (balanceAfter < 0) throw badRequest("Insufficient SMS credits.");
    return tx.smsCreditLedger.create({
      data: {
        orgId: input.orgId,
        delta: input.delta,
        reason: input.reason,
        refType: input.refType ?? null,
        refId: input.refId ?? null,
        balanceAfter,
        createdById: input.user?.userId ?? null,
        createdByName: input.user?.name ?? null,
      },
    });
  });
  return row;
}

/** Top up (or adjust) an org's credits — a financial action, audited. */
export async function grantCredits(
  user: SessionUser,
  input: { amount?: number; reason?: string; note?: string },
  meta: { ip?: string; userAgent?: string },
) {
  const amount = Math.trunc(Number(input?.amount));
  if (!Number.isFinite(amount) || amount === 0) throw badRequest("amount (non-zero integer) is required.");
  if (Math.abs(amount) > 1_000_000) throw badRequest("amount is unreasonably large.");
  const reason = amount > 0 ? (input.reason || "manual_topup") : input.reason || "adjustment";
  const row = await appendRow({ orgId: user.orgId, delta: amount, reason, user });
  await audit({
    orgId: user.orgId,
    actor: user,
    action: "comms.sms.credits.grant",
    entityType: "sms_credit_ledger",
    entityId: row.id,
    after: { delta: amount, reason, balanceAfter: row.balanceAfter, note: input.note },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { balance: row.balanceAfter, delta: amount };
}

/** Balance + recent ledger rows for the credits card (bootstraps the welcome grant). */
export async function creditsOverview(user: SessionUser) {
  await ensureSeedCredits(user.orgId);
  const balance = await creditBalance(user.orgId);
  const rows = await db.smsCreditLedger.findMany({
    where: { orgId: user.orgId },
    orderBy: { createdAt: "desc" },
    take: 25,
  });
  return {
    balance,
    ledger: rows.map((r) => ({
      id: r.id,
      delta: r.delta,
      reason: r.reason,
      refType: r.refType,
      refId: r.refId,
      balanceAfter: r.balanceAfter,
      by: r.createdByName,
      at: r.createdAt,
    })),
  };
}

/**
 * Spend credits for an SMS send. Throws when the balance cannot cover the
 * cost — callers should surface "insufficient credits" instead of sending.
 */
export async function spendCredits(
  orgId: string,
  segments: number,
  ref: { type: string; id: string },
): Promise<{ balanceAfter: number }> {
  if (segments <= 0) return { balanceAfter: await creditBalance(orgId) };
  const row = await appendRow({ orgId, delta: -segments, reason: "sms_send", refType: ref.type, refId: ref.id });
  return { balanceAfter: row.balanceAfter };
}

/** Permission gate for top-ups — same staff allowed to spend SMS credits. */
export function assertCanManageCredits(user: SessionUser) {
  const perm = CHANNEL_SEND_PERMISSION.sms;
  const granted = user.permissions.some(
    (p) => p === "*" || p === perm || (p.endsWith(".*") && perm.startsWith(p.slice(0, -1))),
  );
  if (!granted) throw forbidden(`Managing SMS credits requires the "${perm}" permission.`);
}
