/**
 * Distributed rate limiter facade for the abuse-sensitive DMS endpoints
 * (public share redemption, file downloads, uploads). Call sites depend only
 * on checkRate() throwing a 429 ApiError; the counters now live in the shared
 * database so they survive restarts and work across multiple instances.
 */
import { checkRateDb } from "@/server/services/rate-limit-db";

/**
 * Throw a 429 when `key` exceeds `limit` requests per `windowMs`.
 * @param key    stable identity, e.g. "share-redeem:{ip}"
 * @param limit  max requests per window
 * @param windowMs window length (default 60s)
 */
export async function checkRate(key: string, limit: number, windowMs = 60_000): Promise<void> {
  await checkRateDb(key, limit, windowMs);
}
