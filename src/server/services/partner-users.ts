import { randomBytes } from "crypto";
import { db } from "@/server/db";
import { hashPassword, verifyPassword } from "@/server/auth";
import { badRequest, conflict, notFound } from "@/server/http";
import { PARTNER_ROLES } from "@/server/partner-auth";
import type { PartnerActor } from "@/server/services/partner";

/**
 * Partner team management (backend only).
 * The vendor layer supports staff accounts with bounded authority (see
 * partner-auth.ts RBAC). Owners manage the team; every mutation is audited
 * under the "partner_console" sentinel org so the trail stays queryable
 * (AuditLog.orgId is a plain string column, not a FK).
 */

const AUDIT_ORG_SENTINEL = "partner_console";

export interface PartnerUserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}

function userRow(u: {
  id: string; email: string; name: string; role: string; status: string;
  mustChangePassword: boolean; lastLoginAt: Date | null; createdAt: Date;
}): PartnerUserRow {
  return { ...u };
}

export async function listPartnerUsers(): Promise<{ rows: PartnerUserRow[] }> {
  const rows = await db.partnerUser.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true, email: true, name: true, role: true, status: true,
      mustChangePassword: true, lastLoginAt: true, createdAt: true,
    },
  });
  return { rows: rows.map(userRow) };
}

export interface CreatePartnerUserInput {
  name: string;
  email: string;
  role: string;
}

/**
 * Creates a partner staff account with a one-time temp password (returned
 * exactly once — never stored in plaintext, never audited). The account is
 * flagged mustChangePassword: the console forces a reset at first login.
 */
export async function createPartnerUser(
  input: CreatePartnerUserInput,
  actor: PartnerActor,
): Promise<PartnerUserRow & { tempPassword: string }> {
  const name = input.name?.trim();
  if (!name) throw badRequest("Name is required.");
  const email = input.email?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest("A valid email is required.");
  const role = input.role?.trim() || "support";
  if (!PARTNER_ROLES.includes(role as (typeof PARTNER_ROLES)[number])) {
    throw badRequest(`Role must be one of ${PARTNER_ROLES.join(", ")}.`);
  }

  const existing = await db.partnerUser.findUnique({ where: { email }, select: { id: true } });
  if (existing) throw conflict("A partner user with this email already exists.");

  const tempPassword = randomBytes(9).toString("base64url"); // 12 chars, URL-safe
  const user = await db.partnerUser.create({
    data: {
      email,
      name,
      role,
      passwordHash: hashPassword(tempPassword),
      mustChangePassword: true,
    },
  });

  await db.auditLog.create({
    data: {
      orgId: AUDIT_ORG_SENTINEL,
      actorType: "support",
      actorLabel: actor.label,
      action: "partner.user_created",
      entityType: "partner_user",
      entityId: user.id,
      after: JSON.stringify({ email, role }),
    },
  });

  // tempPassword returned exactly once — the owner copies it to the teammate.
  return { ...userRow(user), tempPassword };
}

export interface UpdatePartnerUserInput {
  role?: string;
  status?: string;
}

/**
 * Role/status changes with a last-owner guard: the partner console must never
 * end up with zero active owners (which would lock team management out).
 */
export async function updatePartnerUser(
  id: string,
  input: UpdatePartnerUserInput,
  actor: PartnerActor,
): Promise<PartnerUserRow> {
  const user = await db.partnerUser.findUnique({ where: { id } });
  if (!user) throw notFound("Partner user not found.");

  const data: { role?: string; status?: string } = {};

  if (input.role !== undefined && input.role !== user.role) {
    const role = input.role?.trim();
    if (!role || !PARTNER_ROLES.includes(role as (typeof PARTNER_ROLES)[number])) {
      throw badRequest(`Role must be one of ${PARTNER_ROLES.join(", ")}.`);
    }
    if (user.role === "owner" && role !== "owner") {
      await assertOtherActiveOwner(id);
    }
    data.role = role;
  }

  if (input.status !== undefined && input.status !== user.status) {
    if (!["active", "disabled"].includes(input.status)) {
      throw badRequest("Status must be active or disabled.");
    }
    if (input.status === "disabled" && user.status === "active") {
      await assertOtherActiveOwner(id);
      // Disabling an account immediately revokes its sessions — a disabled
      // staff member must not keep a live console session.
      await db.partnerSession.updateMany({ where: { partnerUserId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    data.status = input.status;
  }

  if (Object.keys(data).length === 0) throw badRequest("Nothing to update.");

  const updated = await db.partnerUser.update({
    where: { id },
    data,
    select: {
      id: true, email: true, name: true, role: true, status: true,
      mustChangePassword: true, lastLoginAt: true, createdAt: true,
    },
  });

  await db.auditLog.create({
    data: {
      orgId: AUDIT_ORG_SENTINEL,
      actorType: "support",
      actorLabel: actor.label,
      action: "partner.user_updated",
      entityType: "partner_user",
      entityId: id,
      before: JSON.stringify({ role: user.role, status: user.status }),
      after: JSON.stringify(data),
    },
  });

  return userRow(updated);
}

/** Throws unless another ACTIVE owner exists besides `excludeId`. */
async function assertOtherActiveOwner(excludeId: string) {
  const owners = await db.partnerUser.findMany({
    where: { role: "owner", status: "active", id: { not: excludeId } },
    select: { id: true },
  });
  if (owners.length === 0) {
    throw conflict("This is the last active owner — promote another owner before changing it.");
  }
}

/**
 * Self-service password reset (forced after a temp-password login). Verifies
 * the current password, enforces a 10-char minimum, and clears the
 * mustChangePassword flag. Other sessions are revoked.
 */
export async function changeOwnPassword(
  partnerUserId: string,
  currentPassword: string,
  newPassword: string,
  actor: PartnerActor,
): Promise<{ ok: true }> {
  const user = await db.partnerUser.findUnique({ where: { id: partnerUserId } });
  if (!user) throw notFound("Partner user not found.");
  if (!verifyPassword(currentPassword, user.passwordHash)) {
    throw badRequest("Current password is incorrect.");
  }
  if (!newPassword || newPassword.length < 10) {
    throw badRequest("New password must be at least 10 characters.");
  }
  await db.partnerUser.update({
    where: { id: partnerUserId },
    data: { passwordHash: hashPassword(newPassword), mustChangePassword: false },
  });
  // Keep the CURRENT session (the actor is mid-flow) but revoke every other.
  await db.partnerSession.updateMany({
    where: { partnerUserId, revokedAt: null, id: { not: actor.sessionId ?? "__none__" } },
    data: { revokedAt: new Date() },
  });
  await db.auditLog.create({
    data: {
      orgId: AUDIT_ORG_SENTINEL,
      actorType: "support",
      actorLabel: actor.label,
      action: "partner.user_password_changed",
      entityType: "partner_user",
      entityId: partnerUserId,
    },
  });
  return { ok: true };
}
