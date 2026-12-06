import { createHash, randomUUID } from "crypto";
import { db } from "@/server/db";
import type { SessionUser } from "@/server/permissions";

/**
 * Append-only audit service (backend only).
 * Every write to people / money / care / roles / exports goes through here
 * in the same logical step as the mutation (04-architecture §3.10, F rule 6).
 *
 * Tamper-evidence: each entry stores a SHA-256 hash over its canonical payload
 * AND the previous entry's hash for the same org. Changing or deleting a row
 * breaks the chain, which `verifyAuditChain()` detects. Legacy rows written
 * before this feature have hash = null and are treated as a genesis boundary.
 */
export interface AuditEntry {
  orgId: string;
  actor?: { membershipId: string | null; name: string } | null;
  /** Display label when there is no membership behind the action (e.g. a public form). */
  actorLabel?: string | null;
  actorType?: "user" | "system" | "support";
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

const GENESIS = "0000000000000000000000000000000000000000000000000000000000000000";

function canonicalPayload(row: {
  id: string; orgId: string; actorMembershipId: string | null; actorType: string;
  actorLabel: string | null; action: string; entityType: string; entityId: string | null;
  before: string | null; after: string | null; ip: string | null; userAgent: string | null;
  requestId: string | null; createdAt: Date;
}): string {
  return JSON.stringify([
    row.id, row.orgId, row.actorMembershipId, row.actorType, row.actorLabel,
    row.action, row.entityType, row.entityId, row.before, row.after,
    row.ip, row.userAgent, row.requestId, row.createdAt.toISOString(),
  ]);
}

function chainHash(prevHash: string | null, payload: string): string {
  return createHash("sha256").update(`${prevHash || GENESIS}|${payload}`).digest("hex");
}

export async function audit(entry: AuditEntry) {
  const snap = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v));
  const id = randomUUID();
  const createdAt = new Date();
  // Serialized per org by ordering on the most recent row. Concurrent writes
  // may interleave, but each row still points at an existing predecessor, so
  // deletion/tampering remains detectable.
  // Link to the last HASHED row, skipping legacy rows written before chaining
  // existed — otherwise every legacy row would silently restart the chain.
  const previous = await db.auditLog.findFirst({
    where: { orgId: entry.orgId, hash: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { hash: true },
  });
  const prevHash = previous?.hash ?? null;
  const row = {
    id,
    orgId: entry.orgId,
    actorMembershipId: entry.actor?.membershipId ?? null,
    actorType: entry.actorType ?? "user",
    actorLabel: entry.actorLabel ?? entry.actor?.name ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: snap(entry.before) ?? null,
    after: snap(entry.after) ?? null,
    ip: entry.ip ?? null,
    userAgent: entry.userAgent ?? null,
    requestId: entry.requestId ?? null,
    createdAt,
  };
  await db.auditLog.create({
    data: { ...row, prevHash, hash: chainHash(prevHash, canonicalPayload(row)) },
  });
}

/** Walk an org's audit trail and confirm every hash matches its predecessor. */
export async function verifyAuditChain(orgId: string): Promise<{
  ok: boolean; checked: number; legacy: number; brokenAt?: string;
}> {
  const rows = await db.auditLog.findMany({
    where: { orgId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  let checked = 0;
  let legacy = 0;
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.hash) {
      // Legacy row, or one written by a direct db.auditLog.create call.
      legacy++;
      continue;
    }
    const declaredPrev = row.prevHash || GENESIS;
    // A declared predecessor must be genesis or a hash we have already seen.
    // If a chained row was deleted or reordered, this check fails.
    if (declaredPrev !== GENESIS && !seen.has(declaredPrev)) {
      return { ok: false, checked, legacy, brokenAt: row.id };
    }
    const actual = chainHash(declaredPrev, canonicalPayload(row));
    if (row.hash !== actual) {
      return { ok: false, checked, legacy, brokenAt: row.id };
    }
    seen.add(row.hash);
    checked++;
  }
  return { ok: true, checked, legacy };
}

/** Parse JSON columns safely. */
export function j<T = any>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
