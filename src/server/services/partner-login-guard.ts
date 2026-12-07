/**
 * Partner login brute-force guard (backend only).
 *
 * Two independent, FAILURE-DRIVEN mechanisms — successful sign-ins never
 * consume budget (rate limiter counts failures only):
 *
 * 1. IP failure rate — sliding 1-minute window; blunts password-spraying
 *    bursts that hop across e-mail addresses.
 * 2. IP+e-mail lockout with exponential backoff — applies identically to
 *    KNOWN and UNKNOWN addresses, so the lock transition cannot be used to
 *    enumerate accounts (same 429 body shape as the account lock in
 *    partner-auth.ts). Locks are time-bounded, backoff decays after 24h, and a
 *    successful sign-in clears the failure debt.
 *
 * State lives in the shared database (PartnerLoginThreat), so limits survive
 * restarts and apply to every server instance. Writes happen in a transaction
 * so concurrent failures cannot lose increments or reset a lock.
 */
import { db } from "@/server/db";

const FAILURE_WINDOW_MS = 60_000;
const IP_FAILURE_MAX = 20;
const EMAIL_FAIL_THRESHOLD = 8;
const EMAIL_FAIL_WINDOW_MS = 15 * 60_000;
const BASE_LOCK_MS = 15 * 60_000;
const MAX_LOCK_MS = 6 * 3_600_000;
const VIOLATION_DECAY_MS = 24 * 3_600_000;

const ipKey = (ip: string) => `ip:${ip}`;
const emailKey = (ip: string, email: string) => `email:${ip}|${email.toLowerCase()}`;

function parseFails(raw: string | null | undefined): number[] {
  try {
    const value = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((n) => typeof n === "number") : [];
  } catch {
    return [];
  }
}

/** Seconds until the IP+e-mail bucket unlocks (0 = not locked). */
export async function ipEmailLockRemaining(ip: string, email: string): Promise<number> {
  const row = await db.partnerLoginThreat.findUnique({ where: { key: emailKey(ip, email) }, select: { lockedUntil: true } });
  if (!row?.lockedUntil || row.lockedUntil.getTime() <= Date.now()) return 0;
  return Math.ceil((row.lockedUntil.getTime() - Date.now()) / 1000);
}

/** True when this IP has burned its failure budget (failures only). */
export async function ipFailureRateExceeded(ip: string): Promise<boolean> {
  const row = await db.partnerLoginThreat.findUnique({ where: { key: ipKey(ip) }, select: { fails: true } });
  const now = Date.now();
  const hits = parseFails(row?.fails).filter((t) => now - t < FAILURE_WINDOW_MS);
  return hits.length >= IP_FAILURE_MAX;
}

/** Record ONE failed credential attempt (401 outcome). */
export async function recordLoginFailure(ip: string, email: string): Promise<void> {
  const now = Date.now();
  const ipK = ipKey(ip);
  const emK = emailKey(ip, email);
  await db.$transaction(async (tx) => {
    const [ipRow, emRow] = await Promise.all([
      tx.partnerLoginThreat.findUnique({ where: { key: ipK }, select: { fails: true } }),
      tx.partnerLoginThreat.findUnique({ where: { key: emK } }),
    ]);
    const ipFails = parseFails(ipRow?.fails).filter((t) => now - t < FAILURE_WINDOW_MS);
    ipFails.push(now);
    await tx.partnerLoginThreat.upsert({
      where: { key: ipK },
      create: { key: ipK, fails: JSON.stringify(ipFails) },
      update: { fails: JSON.stringify(ipFails) },
    });

    let fails = parseFails(emRow?.fails).filter((t) => now - t < EMAIL_FAIL_WINDOW_MS);
    fails.push(now);
    let violations = emRow?.violations ?? 0;
    let lockedUntil = emRow?.lockedUntil ?? null;
    let lastLockAt = emRow?.lastLockAt?.getTime() ?? 0;
    if (fails.length >= EMAIL_FAIL_THRESHOLD) {
      if (now - lastLockAt > VIOLATION_DECAY_MS) violations = 0;
      violations += 1;
      const lockMs = Math.min(BASE_LOCK_MS * 2 ** (violations - 1), MAX_LOCK_MS);
      lockedUntil = new Date(now + lockMs);
      lastLockAt = now;
      fails = []; // reset the window after each lock
    }
    await tx.partnerLoginThreat.upsert({
      where: { key: emK },
      create: {
        key: emK, fails: JSON.stringify(fails), violations,
        lockedUntil, lastLockAt: lastLockAt ? new Date(lastLockAt) : null,
      },
      update: {
        fails: JSON.stringify(fails), violations,
        lockedUntil, lastLockAt: lastLockAt ? new Date(lastLockAt) : null,
      },
    });
  });
}

/** Clear the IP+e-mail bucket after a successful sign-in. */
export async function clearLoginFailures(ip: string, email: string): Promise<void> {
  await db.partnerLoginThreat.deleteMany({ where: { key: emailKey(ip, email) } });
}
