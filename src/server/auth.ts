import { scryptSync, randomBytes, timingSafeEqual, createHash } from "crypto";
import { db } from "@/server/db";
import type { SessionUser } from "@/server/permissions";
import {
  ROLE_TEMPLATES, PERMISSIONS, effectivePermissionsForRoles, moduleAccessForRoles,
} from "@/server/permissions";
import { licenseGateForOrg } from "@/server/services/partner";
import { ensureFirstRunBootstrap } from "@/server/bootstrap";

/**
 * Auth service (backend only).
 * • scrypt password hashing (no external deps; Windows-friendly)
 * • DB-backed sessions; cookie carries an opaque random id
 * • session revocation on logout / deactivation
 * • audit of login events
 */
export const SESSION_COOKIE = "chms_session";
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // sessions last (P4: "Sessions last.")

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [salt, hash] = stored.split(":");
    const candidate = scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, "hex");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface LoginResult {
  ok: boolean;
  error?: string;
  user?: SessionUser;
  sessionId?: string;
  /** Password accepted but a second factor is required before a session. */
  mfaRequired?: boolean;
}

export async function login(email: string, password: string, meta: { ip?: string; userAgent?: string }): Promise<LoginResult> {
  // First login on a fresh hosted deployment provisions the tenant (no-op
  // once any user exists). Self-guarding — never blocks the login path.
  await ensureFirstRunBootstrap();
  const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user || user.status !== "active") return { ok: false, error: "Invalid email or password." };
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    return { ok: false, error: "Account temporarily locked. Try again later." };
  }
  if (!verifyPassword(password, user.passwordHash)) {
    // Atomic increment: a read-modify-write here loses increments under
    // concurrent attempts, which lets a distributed brute force skip lockout.
    await db.user.update({ where: { id: user.id }, data: { failedAttempts: { increment: 1 } } });
    const fresh = await db.user.findUnique({ where: { id: user.id }, select: { failedAttempts: true } });
    const failed = fresh?.failedAttempts ?? user.failedAttempts + 1;
    if (failed >= 8) {
      await db.user.update({
        where: { id: user.id },
        data: { lockedUntil: new Date(Date.now() + 15 * 60 * 1000) },
      });
    }
    await writeLoginAudit(user.id, user.email, "auth.login_failed", meta);
    return { ok: false, error: "Invalid email or password." };
  }

  // Password accepted — but an enrolled second factor must be verified before
  // any session is issued. The API layer creates a short-lived challenge token.
  if (user.twoFactorEnabled) {
    await writeLoginAudit(user.id, user.email, "auth.login_mfa_required", meta);
    return { ok: true, mfaRequired: true };
  }

  return issueSessionForUser(user, "pwd", "auth.login", meta);
}

/**
 * Issue a DB session for an already-authenticated user (password or magic
 * link). Shared by password login and magic-link sign-in so both enforce the
 * identical membership / license gate. Extracted verbatim from login().
 */
export async function issueSessionForUser(
  user: { id: string; email: string; name: string | null; preferences?: string | null; mustChangePassword?: boolean },
  amr: "pwd" | "magic" | "totp",
  auditAction: string,
  meta: { ip?: string; userAgent?: string }
): Promise<LoginResult> {
  // first active membership across tenants (a user email lives in one church per deployment).
  // pending_verification tenants may sign in and use non-payment features
  // immediately (tenant onboarding spec §2 step 2) — payments are gated
  // separately in the giving service, and suspension still blocks everything.
  const membership = await db.membership.findFirst({
    where: {
      userId: user.id,
      status: "active",
      org: { status: { in: ["active", "pending_verification"] }, deletedAt: null }, // archived tenants never pass
    },
    include: {
      org: true,
      person: { select: { photoUrl: true } },
      roleAssignments: { include: { role: { include: { permissions: true } } } },
    },
    orderBy: { joinedAt: "asc" },
  });
  if (!membership) return { ok: false, error: "No active membership for this account." };

  // license gate — enforced BEFORE any session is issued
  const gate = await licenseGateForOrg(membership.orgId);
  if (!gate.ok) {
    await writeLoginAudit(user.id, user.email, "auth.login_blocked", meta);
    return { ok: false, error: gate.message };
  }

  // Effective permissions: the module matrix is authoritative for ladder keys;
  // RolePermission rows contribute only advanced grants. This makes OFF/READ
  // reductions real for API gates and Shepherd, not just for the nav.
  const perms = effectivePermissionsForRoles(membership.roleAssignments.map((ra) => ra.role));
  applyGivingVisibilitySetting(perms, membership.org.settings);
  const moduleAccess = moduleAccessForRoles(membership.roleAssignments.map((ra) => ra.role));
  const session = await db.session.create({
    data: {
      id: randomBytes(24).toString("hex"),
      userId: user.id,
      membershipId: membership.id,
      amr,
      ip: meta.ip, userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    },
  });
  await db.user.update({
    where: { id: user.id },
    data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() },
  });
  await db.session.updateMany({
    where: { userId: user.id, id: { not: session.id }, revokedAt: null, createdAt: { lt: new Date(Date.now() - 90 * 24 * 3600 * 1000) } },
    data: { revokedAt: new Date() },
  });
  await writeLoginAudit(user.id, user.email, auditAction, meta);

  const campus = membership.defaultCampusId
    ? await db.campus.findUnique({ where: { id: membership.defaultCampusId } })
    : await db.campus.findFirst({ where: { orgId: membership.orgId, isPrimary: true } });

  return {
    ok: true,
    sessionId: session.id,
    user: {
      sessionId: session.id,
      userId: user.id,
      membershipId: membership.id,
      orgId: membership.orgId,
      orgName: membership.org.name,
      campusId: campus?.id ?? null,
      campusName: campus?.name ?? null,
      email: user.email,
      name: user.name ?? user.email,
      personId: membership.personId,
      photoUrl: membership.person?.photoUrl ?? null,
      roleKeys: membership.roleAssignments.map((ra) => ra.role.key),
      roleNames: [...new Set(membership.roleAssignments.map((ra) => ra.role.name))],
      permissions: perms,
      moduleAccess,
      amr,
      preferences: user.preferences ?? null,
      mustChangePassword: user.mustChangePassword ?? false,
    },
  };
}

/**
 * Create a single-use token whose PURPOSE carries flow-specific context
 * (`member_invite|<orgId>`, `impersonation|<orgId>|<partnerId>|<label>`).
 * Only the sha256 hash is stored; the raw value goes out in the link.
 * Used by flows that own their own token semantics (member invites,
 * partner impersonation) — the magic-link/reset routes keep createAuthToken.
 */
export async function createPurposeToken(userId: string, purpose: string, ttlMs: number): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.authToken.create({
    data: { userId, purpose, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) },
  });
  return token;
}

/**
 * Atomically claim a single-use token whose purpose STARTS WITH `prefix`
 * (callers pass the trailing separator too, e.g. "member_invite|"). Same
 * double-spend protection as consumeAuthToken: the conditional updateMany
 * wins for exactly one caller; the loser gets null. Returns the record
 * (purpose + owning user) or null.
 */
export async function claimScopedAuthToken(token: string, prefix: string) {
  if (!token || token.length > 256) return null;
  const record = await db.authToken.findFirst({
    where: {
      tokenHash: sha256(token),
      purpose: { startsWith: prefix },
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    include: { user: true },
    orderBy: { createdAt: "desc" },
  });
  if (!record || record.user.status !== "active") return null;
  const claimed = await db.authToken.updateMany({
    where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (claimed.count === 0) return null;
  return record;
}

async function writeLoginAudit(userId: string, email: string, action: string, meta: { ip?: string; userAgent?: string }) {
  const membership = await db.membership.findFirst({ where: { userId } });
  await db.auditLog.create({
    data: {
      orgId: membership?.orgId ?? "system",
      actorMembershipId: membership?.id ?? null,
      actorType: "user",
      actorLabel: email,
      action,
      entityType: "user",
      entityId: userId,
      ip: meta.ip, userAgent: meta.userAgent,
    },
  });
}

export function expandPermissions(bundles: string[][]): string[] {
  const out = new Set<string>();
  for (const bundle of bundles) {
    for (const p of bundle) {
      // expand wildcards so CLIENT-side gating (includes()) sees concrete grants;
      // the server can() additionally resolves wildcards defensively.
      if (p === "*") {
        for (const perm of PERMISSIONS) out.add(perm);
        continue;
      }
      if (p.endsWith(".*")) {
        const prefix = p.slice(0, -1); // keep the dot
        for (const perm of PERMISSIONS) if (perm.startsWith(prefix)) out.add(perm);
        continue;
      }
      out.add(p);
    }
  }
  return [...out];
}

/**
 * Church setting `pastorCanViewIndividualGiving` (default FALSE): roles holding
 * the candidate permission "giving.view.pastor" see individual gift histories
 * only when the church has explicitly opted in. Aggregate oversight
 * (accounting.view) is unaffected. Mutates `perms` in place.
 */
export function applyGivingVisibilitySetting(perms: string[], orgSettings: string | null | undefined) {
  if (!perms.includes("giving.view.pastor") || perms.includes("giving.view.all")) return;
  let enabled = false;
  try {
    const settings = orgSettings ? (JSON.parse(orgSettings) as Record<string, unknown>) : {};
    enabled = settings?.pastorCanViewIndividualGiving === true;
  } catch {
    enabled = false;
  }
  if (enabled) perms.push("giving.view.all");
}

export async function getSessionUser(sessionId: string | undefined | null): Promise<SessionUser | null> {
  if (!sessionId) return null;
  const session = await db.session.findUnique({
    where: { id: sessionId },
    include: {
      user: true,
      membership: {
        include: {
          org: true,
          person: { select: { photoUrl: true } },
          roleAssignments: { include: { role: { include: { permissions: true } } } },
        },
      },
    },
  });
  if (!session || !session.membership || session.revokedAt || session.expiresAt.getTime() < Date.now()) return null;
  if (session.user.status !== "active" || session.membership.status !== "active") return null;
  // suspended/archived tenants lose access immediately. pending_verification
  // tenants stay signed in — their limitation is payments (see giving.ts),
  // which keeps a new church usable from day one while CAC review completes.
  // Defense-in-depth: a soft-deleted (archived) org is rejected even if a
  // stale status string slipped through.
  if (
    !["active", "pending_verification"].includes(session.membership.org.status) ||
    session.membership.org.deletedAt !== null
  ) {
    return null;
  }

  const membership = session.membership;
  const perms = effectivePermissionsForRoles(membership.roleAssignments.map((ra) => ra.role));
  applyGivingVisibilitySetting(perms, membership.org.settings);
  const moduleAccess = moduleAccessForRoles(membership.roleAssignments.map((ra) => ra.role));
  const campus = membership.defaultCampusId
    ? await db.campus.findUnique({ where: { id: membership.defaultCampusId } })
    : await db.campus.findFirst({ where: { orgId: membership.orgId, isPrimary: true } });

  return {
    sessionId: session.id,
    userId: session.userId,
    membershipId: membership.id,
    orgId: membership.orgId,
    orgName: membership.org.name,
    campusId: campus?.id ?? null,
    campusName: campus?.name ?? null,
    email: session.user.email,
    name: session.user.name ?? session.user.email,
    personId: membership.personId,
    photoUrl: membership.person?.photoUrl ?? null,
    roleKeys: membership.roleAssignments.map((ra) => ra.role.key),
    roleNames: [...new Set(membership.roleAssignments.map((ra) => ra.role.name))],
    permissions: perms,
    moduleAccess,
    amr: session.amr,
    preferences: session.user.preferences,
    mustChangePassword: session.user.mustChangePassword,
  };
}

export async function revokeSession(sessionId: string) {
  await db.session.updateMany({ where: { id: sessionId }, data: { revokedAt: new Date() } });
}

/** Validate a kiosk token → scoped kiosk principal. */
export async function getKioskContext(kioskToken: string) {
  const cs = await db.checkinSession.findUnique({
    where: { kioskToken },
    include: { event: true },
  });
  if (!cs || cs.closedAt || cs.closesAt.getTime() < Date.now()) return null;
  // Soft-delete sweep — archived/suspended tenants lose kiosk access even
  // though their device token is still technically valid. CheckinSession
  // carries only a plain orgId column (no relation chain via event.campus),
  // so resolve the org directly.
  const org = await db.organization.findFirst({ where: { id: cs.orgId, deletedAt: null } });
  if (!org || org.status !== "active") return null;
  return cs;
}

/** Tokenized assignment links (no-login accept/decline). */
export function newResponseToken(): string {
  return "tok_" + randomBytes(12).toString("hex");
}
