/**
 * Distributed rate limiting (backend only).
 *
 * The previous limiters were per-process Maps: counters vanished on restart
 * and were useless with more than one server instance. This module stores
 * hits in the shared database instead, so a throttle survives cold starts and
 * applies to every instance. It is deliberately small — one row per hit,
 * with an index for window counting and periodic pruning.
 */
import { db } from "@/server/db";
import { ApiError } from "@/server/http";

const PRUNE_EVERY_MS = 5 * 60 * 1000;
const PRUNE_OLDER_THAN_MS = 60 * 60 * 1000;
let lastPrune = 0;

async function pruneOldHits(now: number) {
  if (now - lastPrune < PRUNE_EVERY_MS) return;
  lastPrune = now;
  await db.rateLimitHit.deleteMany({
    where: { createdAt: { lt: new Date(now - PRUNE_OLDER_THAN_MS) } },
  }).catch(() => {});
}

/** Number of hits recorded for `key` inside the sliding window. */
export async function rateLimitCount(key: string, windowMs = 60_000): Promise<number> {
  const now = Date.now();
  await pruneOldHits(now);
  return db.rateLimitHit.count({
    where: { key, createdAt: { gt: new Date(now - windowMs) } },
  });
}

/** Record one hit. Call after `rateLimitCount` and deciding the request is allowed. */
export async function recordRateHit(key: string): Promise<void> {
  await db.rateLimitHit.create({ data: { key } });
}

/** Throwing variant — drop-in replacement for the old sync checkRate(). */
export async function checkRateDb(key: string, limit: number, windowMs = 60_000): Promise<void> {
  const count = await rateLimitCount(key, windowMs);
  if (count >= limit) {
    throw new ApiError(429, "rate_limited", "Too many requests. Please try again shortly.");
  }
  await recordRateHit(key);
}

/** Status variant for callers that need a retry-after hint (e.g. AI turns). */
export async function rateLimitStatus(key: string, max: number, windowMs: number): Promise<{ ok: boolean; retryAfterSeconds?: number }> {
  const now = Date.now();
  await pruneOldHits(now);
  const hits = await db.rateLimitHit.findMany({
    where: { key, createdAt: { gt: new Date(now - windowMs) } },
    select: { createdAt: true },
    orderBy: { createdAt: "asc" },
    take: max + 1,
  });
  if (hits.length >= max) {
    const oldest = hits[0]?.createdAt.getTime() ?? now;
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
  }
  await recordRateHit(key);
  return { ok: true };
}

/** Boolean variant used by auth routes (enumeration-safe generic responses). */
export async function rateLimitedDb(key: string, max: number, windowMs: number): Promise<boolean> {
  const count = await rateLimitCount(key, windowMs);
  if (count >= max) return true;
  await recordRateHit(key);
  return false;
}

/** Remove all hits sharing a prefix (e.g. after a successful sign-in). */
export async function clearRateHits(prefix: string): Promise<void> {
  await db.rateLimitHit.deleteMany({ where: { key: { startsWith: prefix } } });
}
