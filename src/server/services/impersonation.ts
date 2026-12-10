import { randomBytes } from "crypto";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, notFound } from "@/server/http";
import { createPurposeToken, claimScopedAuthToken } from "@/server/auth";
import { rateLimitedDb } from "@/server/services/rate-limit-db";
import { TENANT_URL_BASE } from "@/server/services/tenant/subdomain";

/**
 * Partner → tenant impersonation ("special admin" sign-in).
 *
 * A partner-console admin can open a church session inside a tenant they
 * manage to diagnose/resolve support issues. The flow is a two-step ticket
 * exchange so it works on any host (the partner console and the tenant app
 * may be served from different origins, and cookies are host-scoped):
 *
 *   1. POST partner/tenants/:id/impersonate (partner session, admin RBAC)
 *      → one-time 5-minute ticket (AuthToken, stored hashed) + accept URL.
 *   2. GET auth/impersonation/accept?ticket=… (public, single-use)
 *      → real church session with amr="impersonation", cookie set for THIS
 *      host, 302 into the app. An `chms_impersonator` companion cookie
 *      carries the partner's label for the in-app banner (cosmetic only —
 *      enforcement is the server-verified `amr` on the session row).
 *
 * Hardening: partner RBAC "admin", per-partner rate limit, target must be an
 * ACTIVE user with an ACTIVE membership in that exact tenant, tenant must be
 * sign-in-able (active/pending_verification, not soft-deleted), ticket is
 * single-use + hashed + 5 minutes, sessions expire after 8 hours, and BOTH
 * ends write `support` audit rows (partner side + tenant side).
 *
 * No schema changes: purpose-string context on AuthToken + Session.amr.
 */

export const IMPERSONATION_AMR = "impersonation";
/** Companion cookie carrying the partner label for the banner (server-read). */
export const IMPERSONATOR_COOKIE = "chms_impersonator";

const TICKET_TTL_MS = 5 * 60 * 1000;
/** Support sessions are short-lived — they must not outlive a working day. */
const SESSION_TTL_MS = 8 * 3600 * 1000;

export interface ImpersonationPartner {
  partnerUserId: string;
  email: string;
}

function isProductionHost(): boolean {
  return (
    process.env.VERCEL_ENV === "production" ||
    (process.env.NODE_ENV === "production" && !process.env.VERCEL)
  );
}

/**
 * Platform origin for cross-host redirects ("" in dev = same-origin paths).
 * Deliberately the APEX platform host, never the tenant subdomain: tenant
 * subdomains only matter for branding, and branding resolves from the SESSION
 * org (/branding/current), so a session opened on the apex shows the correct
 * church everywhere. In dev everything is localhost anyway.
 */
export function platformOrigin(): string {
  const override = process.env.TENANT_URL_BASE?.trim();
  const base = (override
    ? override.replace(/^https?:\/\//, "").replace(/\/+$/, "")
    : isProductionHost()
      ? TENANT_URL_BASE
      : "");
  return base ? `https://${base}` : "";
}

/** Where "Exit support session" sends the browser (partner console). */
export function partnerConsoleUrl(): string {
  return `${platformOrigin()}/?partner=console`;
}

function purposeFor(orgId: string, partner: ImpersonationPartner): string {
  const label = Buffer.from(partner.email, "utf8").toString("base64url");
  return `impersonation|${orgId}|${partner.partnerUserId}|${label}`;
}

export interface ImpersonationTicket {
  token: string;
  target: { userId: string; name: string; email: string };
}

/**
 * Issue a one-time ticket for signing INTO `orgId` as one of its active
 * admins. With no explicit target, prefers owner → admin-ish role → any
 * active member, so support lands in an account that can actually help.
 */
export async function createImpersonationTicket(
  orgId: string,
  targetUserId: string | null | undefined,
  partner: ImpersonationPartner,
): Promise<ImpersonationTicket> {
  // Per-partner rate limit — an admin cannot spray tickets.
  if (await rateLimitedDb(`impersonate|${partner.partnerUserId}`, 15, 5 * 60 * 1000)) {
    throw badRequest("Too many support sign-ins attempted. Try again in a few minutes.");
  }

  const org = await db.organization.findUnique({ where: { id: orgId } });
  if (!org || org.deletedAt) throw notFound("Tenant not found.");
  if (!["active", "pending_verification"].includes(org.status)) {
    throw badRequest("This tenant cannot be signed into right now (it is suspended or archived).");
  }

  const candidates = await db.membership.findMany({
    where: { orgId, status: "active", user: { status: "active" } },
    include: {
      user: { select: { id: true, name: true, email: true } },
      roleAssignments: { include: { role: { select: { key: true } } } },
    },
  });
  if (!candidates.length) {
    throw badRequest("This tenant has no active users to sign in as.");
  }

  let chosen = targetUserId
    ? candidates.find((m) => m.user.id === targetUserId)
    : undefined;
  if (targetUserId && !chosen) {
    throw badRequest("That user is not an active member of this tenant.");
  }
  if (!chosen) {
    chosen =
      candidates.find((m) => m.roleAssignments.some((ra) => ra.role.key === "owner")) ??
      candidates.find((m) => m.roleAssignments.some((ra) => ra.role.key.includes("admin"))) ??
      candidates[0];
  }

  const token = await createPurposeToken(chosen.user.id, purposeFor(orgId, partner), TICKET_TTL_MS);
  return {
    token,
    target: { userId: chosen.user.id, name: chosen.user.name ?? chosen.user.email, email: chosen.user.email },
  };
}

export interface AcceptedImpersonation {
  sessionId: string;
  partnerLabel: string;
  partnerUserId: string;
  target: { userId: string; name: string; email: string };
}

/**
 * Consume a ticket and create the support session. Returns null for any
 * invalid/used/expired/tampered ticket (callers redirect to a notice — the
 * reason is never echoed, to keep tickets non-probing).
 */
export async function acceptImpersonationTicket(
  token: string,
  meta: { ip?: string; userAgent?: string },
): Promise<AcceptedImpersonation | null> {
  const record = await claimScopedAuthToken(token, "impersonation|");
  if (!record) return null;

  const parts = record.purpose.split("|");
  if (parts.length !== 4 || parts[0] !== "impersonation") return null;
  const [, orgId, partnerUserId, labelB64] = parts;
  let partnerLabel: string;
  try {
    partnerLabel = Buffer.from(labelB64, "base64url").toString("utf8");
  } catch {
    return null;
  }

  // The membership behind THIS session must be an active one in the ticketed
  // tenant — mirrors getSessionUser's gates so the session is usable.
  const membership = await db.membership.findFirst({
    where: { userId: record.userId, orgId, status: "active" },
    include: { org: true },
  });
  if (
    !membership ||
    !["active", "pending_verification"].includes(membership.org.status) ||
    membership.org.deletedAt
  ) {
    return null;
  }

  const session = await db.session.create({
    data: {
      id: randomBytes(24).toString("hex"),
      userId: record.userId,
      membershipId: membership.id,
      amr: IMPERSONATION_AMR,
      ip: meta.ip,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    },
  });

  // Tenant-side audit: WHO (which partner) entered AS WHOM — support rows are
  // actorType "support" so they are unmistakable in the church's audit log.
  await audit({
    orgId,
    actorLabel: partnerLabel,
    actorType: "support",
    action: "auth.impersonate_start",
    entityType: "user",
    entityId: record.userId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return {
    sessionId: session.id,
    partnerLabel,
    partnerUserId,
    target: {
      userId: record.userId,
      name: record.user.name ?? record.user.email,
      email: record.user.email,
    },
  };
}

/** Value stored in the companion cookie (banner label only — not trusted). */
export function impersonatorCookieValue(label: string, partnerUserId: string): string {
  return Buffer.from(JSON.stringify({ label, partnerUserId }), "utf8").toString("base64url");
}

/** Read the companion cookie from a request (null when absent/garbled). */
export function readImpersonator(req: Request): { label: string; partnerUserId: string } | null {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() !== IMPERSONATOR_COOKIE) continue;
    try {
      const parsed = JSON.parse(Buffer.from(part.slice(idx + 1).trim(), "base64url").toString("utf8"));
      if (parsed && typeof parsed.label === "string") {
        return { label: parsed.label, partnerUserId: typeof parsed.partnerUserId === "string" ? parsed.partnerUserId : "" };
      }
    } catch {
      return null;
    }
  }
  return null;
}
