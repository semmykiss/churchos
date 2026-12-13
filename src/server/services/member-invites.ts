import { randomBytes } from "crypto";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, conflict, forbidden } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import {
  hashPassword, createPurposeToken, claimScopedAuthToken, issueSessionForUser, sha256,
} from "@/server/auth";
import { deliverEmail } from "@/server/services/integrations";
import { rateLimitedDb } from "@/server/services/rate-limit-db";
import { resolveCampusIdByName } from "@/server/services/people";

/**
 * Invite people to a tenant BY EMAIL.
 *
 * The admin sends an invite from Access → Members; the invitee opens the
 * one-time link, fills in the basics (full name + a password they generate),
 * and lands signed in — everything else on the profile can be completed later.
 *
 * No schema changes: the invitee pre-exists as a User with a placeholder
 * password hash (unknown to everyone) and a Membership with status
 * "invited", which every gate already treats as NOT signed in
 * (getSessionUser / issueSessionForUser both require status "active").
 * The one-time token is an AuthToken with purpose `member_invite|<orgId>`
 * (7-day TTL, stored hashed, single-use, atomic claim).
 *
 * If the church's SMTP integration isn't configured, the response carries
 * the link so the admin can copy it — the invite never dead-ends.
 */

type Meta = { ip?: string; userAgent?: string };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

/**
 * Optional profile fields an admin can pre-fill when sending an email invite.
 * Stored in Organization.settings keyed by the token hash until acceptance
 * (no schema migration; only the token hash is stored, never the raw token).
 */
export interface InvitePrefill {
  birthdate?: string; // yyyy-mm-dd
  weddingAnniversary?: string; // yyyy-mm-dd
  phone?: string;
  address?: string;
  parish?: string;
}

const PREFILL_KEY = "memberInvitePrefill";
/** Drop prefill entries older than the invite TTL plus a small grace window. */
const PREFILL_MAX_AGE_MS = INVITE_TTL_MS + 24 * 3600 * 1000;

type PrefillMap = Record<string, InvitePrefill & { at: string }>;

function hasPrefill(p?: InvitePrefill | null): boolean {
  if (!p) return false;
  return Boolean(p.birthdate || p.weddingAnniversary || p.phone || p.address || p.parish);
}

function parseSettings(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function savePrefill(orgId: string, tokenHash: string, prefill: InvitePrefill) {
  if (!hasPrefill(prefill)) return;
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  if (!org) return;
  const settings = parseSettings(org.settings);
  const map: PrefillMap = (settings[PREFILL_KEY] && typeof settings[PREFILL_KEY] === "object")
    ? settings[PREFILL_KEY] as PrefillMap
    : {};
  // Prune stale entries so the blob stays bounded.
  const cutoff = Date.now() - PREFILL_MAX_AGE_MS;
  for (const [k, v] of Object.entries(map)) {
    if (!v?.at || new Date(v.at).getTime() < cutoff) delete map[k];
  }
  map[tokenHash] = {
    birthdate: prefill.birthdate?.trim() || undefined,
    weddingAnniversary: prefill.weddingAnniversary?.trim() || undefined,
    phone: prefill.phone?.trim() || undefined,
    address: prefill.address?.trim() || undefined,
    parish: prefill.parish?.trim() || undefined,
    at: new Date().toISOString(),
  };
  settings[PREFILL_KEY] = map;
  await db.organization.update({ where: { id: orgId }, data: { settings: JSON.stringify(settings) } });
}

async function loadPrefill(orgId: string, tokenHash: string): Promise<InvitePrefill | null> {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  if (!org) return null;
  const settings = parseSettings(org.settings);
  const map = settings[PREFILL_KEY];
  if (!map || typeof map !== "object") return null;
  return (map as PrefillMap)[tokenHash] ?? null;
}

async function clearPrefill(orgId: string, tokenHash: string) {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  if (!org) return;
  const settings = parseSettings(org.settings);
  const map = settings[PREFILL_KEY];
  if (!map || typeof map !== "object") return;
  if (!(tokenHash in (map as PrefillMap))) return;
  delete (map as PrefillMap)[tokenHash];
  settings[PREFILL_KEY] = map;
  await db.organization.update({ where: { id: orgId }, data: { settings: JSON.stringify(settings) } });
}

function requireManage(user: SessionUser) {
  if (!can(user, "admin.manage")) {
    throw forbidden('Requires "admin.manage" permission (Manage roles & access).');
  }
}

async function resolveRoles(orgId: string, raw: unknown) {
  const roleIds = [...new Set(((Array.isArray(raw) ? raw : []) as unknown[]).map((x) => String(x)))];
  const roles = await db.role.findMany({ where: { orgId, id: { in: roleIds } } });
  if (roles.length !== roleIds.length) {
    throw badRequest("One or more selected roles do not exist in this organization.");
  }
  return { roleIds, roles };
}

export interface MemberInviteResult {
  membershipId: string;
  userId: string;
  email: string;
  link: string;
  delivered: boolean;
  emailError: string | null;
  expiresAt: string;
}

/**
 * Create (or refresh) an invited membership for `email` and email the
 * one-time registration link. Existing users are reused; an account that is
 * already active anywhere is rejected (a user email lives in one church per
 * deployment, so a cross-tenant clash must not silently attach).
 */
export async function createMemberInvite(
  user: SessionUser,
  input: { email?: string; roleIds?: unknown; prefill?: InvitePrefill },
  meta: Meta,
  origin: string,
): Promise<MemberInviteResult> {
  requireManage(user);
  const email = String(input?.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw badRequest("Enter a valid email address.");
  const { roleIds, roles } = await resolveRoles(user.orgId, input?.roleIds);

  // Same-IP throttle as other public-ish auth flows (this one is authenticated,
  // but a compromised admin session should not be able to spray invites).
  if (await rateLimitedDb(`member_invite|${user.userId}`, 40, 10 * 60 * 1000)) {
    throw badRequest("Too many invites sent. Try again in a few minutes.");
  }

  let u = await db.user.findUnique({ where: { email } });
  let membershipId: string;
  let userId: string;

  if (u) {
    const activeAnywhere = await db.membership.findFirst({
      where: { userId: u.id, status: "active", org: { deletedAt: null } },
      select: { orgId: true },
    });
    if (activeAnywhere) {
      throw conflict(
        activeAnywhere.orgId === user.orgId
          ? "This email already has an account in this church."
          : "This email already belongs to another ChurchOS account.",
      );
    }
    const existing = await db.membership.findFirst({ where: { userId: u.id, orgId: user.orgId } });
    if (existing && existing.status === "disabled") {
      throw conflict("This account exists but access is disabled — enable it from the members list instead.");
    }
    if (existing) {
      membershipId = existing.id; // already "invited" here — just re-issue the link
    } else {
      const created = await db.membership.create({
        data: { orgId: user.orgId, userId: u.id, status: "invited", invitedBy: user.userId, defaultCampusId: user.campusId },
      });
      membershipId = created.id;
    }
    userId = u.id;
  } else {
    // Placeholder password: random and never shown, so nobody (including the
    // admin who sent the invite) can sign in before the invitee sets their own.
    u = await db.user.create({
      data: { email, name: null, passwordHash: hashPassword(randomBytes(24).toString("hex")) },
    });
    const created = await db.membership.create({
      data: { orgId: user.orgId, userId: u.id, status: "invited", invitedBy: user.userId, defaultCampusId: user.campusId },
    });
    membershipId = created.id;
    userId = u.id;
  }

  // Link an existing directory person with the same email so the invitee
  // lands on their own record instead of creating a duplicate later.
  const membership = await db.membership.findUnique({ where: { id: membershipId } });
  if (membership && !membership.personId) {
    const person = await db.person.findFirst({ where: { orgId: user.orgId, email }, select: { id: true } });
    if (person) {
      await db.membership.update({ where: { id: membershipId }, data: { personId: person.id } });
    }
  }

  // Roles granted up front — they take effect the moment the invite is accepted.
  for (const roleId of roleIds) {
    const already = await db.roleAssignment.findFirst({ where: { membershipId, roleId } });
    if (!already) {
      await db.roleAssignment.create({
        data: { orgId: user.orgId, membershipId, roleId, scopeType: "all", grantedBy: user.membershipId },
      });
    }
  }

  // Only ONE unclaimed invite per org+user — re-sending invalidates the old
  // link so a forwarded stale email can never be used after a resend.
  await db.authToken.deleteMany({
    where: { userId, purpose: `member_invite|${user.orgId}`, usedAt: null },
  });
  const token = await createPurposeToken(userId, `member_invite|${user.orgId}`, INVITE_TTL_MS);
  // Pre-fill the invitee's registration form with any details the admin typed.
  await savePrefill(user.orgId, sha256(token), input.prefill ?? {});
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const link = `${origin}/invite/${token}`;

  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { name: true } });
  const church = org?.name ?? "ChurchOS";
  const subject = `You're invited to join ${church} on ChurchOS`;
  const intro = `${user.name} invited you to join ${church} on ChurchOS as a team member.`;
  const how = "Open the link below to set your name and choose a password — it takes a minute, and the rest of your profile can be completed later. The link expires in 7 days and can only be used once.";
  const text = `${intro}\n\n${how}\n\n${link}\n\nIf you weren't expecting this invitation, you can safely ignore this email.`;
  const html = `<p>${intro}</p><p>${how}</p><p><a href="${link}">${link}</a></p><p>If you weren't expecting this invitation, you can safely ignore this email.</p>`;
  const result = await deliverEmail(user.orgId, email, subject, text, html);

  await audit({
    orgId: user.orgId,
    actor: user,
    action: "member.invite",
    entityType: "membership",
    entityId: membershipId,
    after: { email, roles: roles.map((r) => r.key), delivered: result.ok },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return {
    membershipId,
    userId,
    email,
    link,
    delivered: result.ok,
    emailError: result.ok ? null : result.error ?? null,
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * Re-issue the invite for a membership still in "invited" status (new token;
 * the previous unclaimed link stops working).
 */
export async function resendMemberInvite(
  user: SessionUser,
  membershipId: string,
  meta: Meta,
  origin: string,
): Promise<MemberInviteResult> {
  requireManage(user);
  const membership = await db.membership.findFirst({
    where: { id: membershipId, orgId: user.orgId },
    include: { user: { select: { id: true, email: true, status: true } } },
  });
  if (!membership) throw badRequest("Member not found.");
  if (membership.status !== "invited") {
    throw badRequest("This invite has already been accepted — use Reset password instead.");
  }
  // Rebuild the input shape createMemberInvite expects (roles are preserved
  // by the existing assignments; no new roles are requested on a resend).
  const result = await createMemberInvite(user, { email: membership.user.email, roleIds: [] }, meta, origin);
  return result;
}

export interface MemberInvitePreview {
  valid: boolean;
  message?: string;
  orgName?: string;
  email?: string;
  inviterName?: string | null;
  name?: string | null;
  /** Admin pre-filled profile fields (the invitee can edit them). */
  prefill?: InvitePrefill;
}

/** Public preview for the accept page — reveals nothing beyond what the
 *  invitee needs to recognize a legitimate email (org + their own address). */
export async function getMemberInvite(token: string): Promise<MemberInvitePreview> {
  if (!token || token.length > 256) return { valid: false, message: "This invite link is invalid or expired." };
  const record = await db.authToken.findFirst({
    where: {
      tokenHash: sha256(token),
      purpose: { startsWith: "member_invite|" },
      usedAt: null,
      expiresAt: { gt: new Date() },
    },
    include: { user: { select: { id: true, email: true, name: true, status: true } } },
  });
  if (!record || record.user.status !== "active") {
    return { valid: false, message: "This invite link is invalid, already used, or expired." };
  }
  const orgId = record.purpose.split("|")[1];
  const membership = await db.membership.findFirst({
    where: { userId: record.user.id, orgId, status: "invited" },
    select: { invitedBy: true, org: { select: { name: true } } },
  });
  if (!membership) return { valid: false, message: "This invite link is invalid, already used, or expired." };

  let inviterName: string | null = null;
  if (membership.invitedBy) {
    const inviter = await db.user.findUnique({ where: { id: membership.invitedBy }, select: { name: true, email: true } });
    inviterName = inviter?.name ?? inviter?.email ?? null;
  }
  const prefill = await loadPrefill(orgId, sha256(token));
  return {
    valid: true,
    orgName: membership.org.name,
    email: record.user.email,
    inviterName,
    name: record.user.name,
    prefill: hasPrefill(prefill)
      ? {
          birthdate: prefill?.birthdate,
          weddingAnniversary: prefill?.weddingAnniversary,
          phone: prefill?.phone,
          address: prefill?.address,
          parish: prefill?.parish,
        }
      : undefined,
  };
}

/**
 * Accept an invite: fill in the basics (name + password), activate the
 * membership, and start a session — the invitee lands inside the app with
 * nothing else to configure.
 */
export async function acceptMemberInvite(
  token: string,
  input: { 
    name?: string; 
    password?: string;
    birthdate?: string; // yyyy-mm-dd
    weddingAnniversary?: string; // yyyy-mm-dd
    phone?: string;
    address?: string;
    parish?: string;
  },
  meta: Meta,
): Promise<{ sessionId: string; user: SessionUser }> {
  const name = String(input?.name ?? "").trim().replace(/\s+/g, " ");
  const password = String(input?.password ?? "");
  if (name.length < 2 || name.length > 120) throw badRequest("Enter your full name.");
  if (password.length < 8) throw badRequest("Password must be at least 8 characters.");
  if (password.length > 128) throw badRequest("Password must be 128 characters or fewer.");

  const record = await claimScopedAuthToken(token, "member_invite|");
  if (!record) throw badRequest("This invite link is invalid, already used, or expired.");
  const orgId = record.purpose.split("|")[1];
  const membership = await db.membership.findFirst({
    where: { userId: record.userId, orgId, status: "invited" },
  });
  if (!membership) throw badRequest("This invite is no longer active.");

  const [firstName, ...rest] = name.split(" ");
  const lastName = rest.join(" ");

  // Merge any admin pre-filled profile fields with what the invitee typed.
  // The prefill is stored (hashed) against this token until acceptance and is
  // removed once the invite is consumed.
  const prefill = await loadPrefill(orgId, sha256(token));
  const birthdate = input.birthdate?.trim() || prefill?.birthdate || undefined;
  const weddingAnniversary = input.weddingAnniversary?.trim() || prefill?.weddingAnniversary || undefined;
  const phone = input.phone?.trim() || prefill?.phone || undefined;
  const address = input.address?.trim() || prefill?.address || undefined;
  const parish = input.parish?.trim() || prefill?.parish || undefined;
  const homeCampusId = parish ? await resolveCampusIdByName(orgId, parish) : undefined;

  // Person: link the directory record the admin already had (matched at
  // invite time by email), or create a minimal one now that names are known.
  let personId = membership.personId;
  if (!personId) {
    const existingPerson = await db.person.findFirst({
      where: { orgId, email: record.user.email },
      select: { id: true, custom: true },
    });
    if (existingPerson) personId = existingPerson.id;
  }

  if (personId) {
    // Update any profile details the admin or invitee provided.
    const existing = await db.person.findUnique({
      where: { id: personId },
      select: { custom: true, directoryPrivacy: true },
    });
    const custom: Record<string, unknown> = {};
    if (existing?.custom) {
      try {
        const parsed = JSON.parse(existing.custom);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) Object.assign(custom, parsed);
      } catch {
        /* ignore malformed legacy JSON */
      }
    }
    if (address) custom.address = address;
    if (parish) custom.parish = parish;

    // Merge opt-ins rather than replacing them, so previous choices survive.
    let privacy: Record<string, unknown> = {};
    if (existing?.directoryPrivacy) {
      try {
        const parsed = JSON.parse(existing.directoryPrivacy);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) privacy = parsed;
      } catch {
        /* ignore malformed legacy JSON */
      }
    }
    if (birthdate) privacy.birthday = true;
    if (weddingAnniversary) privacy.anniversary = true;
    if (phone) privacy.phone = true;
    if (address) privacy.address = true;

    await db.person.update({
      where: { id: personId },
      data: {
        ...(birthdate ? { birthdate: new Date(birthdate) } : {}),
        ...(weddingAnniversary ? { weddingAnniversary: new Date(weddingAnniversary) } : {}),
        ...(phone ? { phone } : {}),
        ...(Object.keys(custom).length > 0 ? { custom: JSON.stringify(custom) } : {}),
        ...(homeCampusId ? { homeCampusId } : {}),
        directoryPrivacy: JSON.stringify(privacy),
      },
    });
  } else {
    const custom: Record<string, unknown> = {};
    if (address) custom.address = address;
    if (parish) custom.parish = parish;
    const privacy: Record<string, unknown> = {};
    if (birthdate) privacy.birthday = true;
    if (weddingAnniversary) privacy.anniversary = true;
    if (phone) privacy.phone = true;
    if (address) privacy.address = true;
    const person = await db.person.create({
      data: {
        orgId,
        firstName,
        lastName,
        email: record.user.email,
        status: "active",
        lifecycleStage: "guest",
        // Optional profile fields from the invite.
        ...(birthdate ? { birthdate: new Date(birthdate) } : {}),
        ...(weddingAnniversary ? { weddingAnniversary: new Date(weddingAnniversary) } : {}),
        ...(phone ? { phone } : {}),
        ...(Object.keys(custom).length > 0 ? { custom: JSON.stringify(custom) } : {}),
        ...(homeCampusId ? { homeCampusId } : {}),
        ...(Object.keys(privacy).length > 0 ? { directoryPrivacy: JSON.stringify(privacy) } : {}),
      },
    });
    personId = person.id;
  }

  await db.$transaction([
    db.user.update({
      where: { id: record.userId },
      data: {
        name,
        passwordHash: hashPassword(password),
        mustChangePassword: false,
        failedAttempts: 0,
        lockedUntil: null,
      },
    }),
    db.membership.update({
      where: { id: membership.id },
      data: { status: "active", personId, joinedAt: new Date() },
    }),
  ]);

  // The token is single-use; drop any pre-filled profile data we kept for it.
  await clearPrefill(orgId, sha256(token));

  await audit({
    orgId,
    actor: { membershipId: membership.id, name },
    action: "member.invite_accept",
    entityType: "membership",
    entityId: membership.id,
    after: { email: record.user.email },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  const result = await issueSessionForUser(
    {
      id: record.userId,
      email: record.user.email,
      name,
      preferences: record.user.preferences,
      mustChangePassword: false,
    },
    "pwd",
    "auth.login_invite",
    meta,
  );
  if (!result.ok || !result.sessionId || !result.user) {
    throw badRequest(result.error ?? "Your account is ready, but sign-in is blocked — contact your administrator.");
  }
  return { sessionId: result.sessionId, user: result.user };
}
