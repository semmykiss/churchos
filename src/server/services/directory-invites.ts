import { randomBytes } from "crypto";
import { db } from "@/server/db";
import { audit } from "@/server/audit";
import { badRequest, forbidden, notFound } from "@/server/http";
import { can, type SessionUser } from "@/server/permissions";
import { sha256 } from "@/server/auth";
import { rateLimitedDb } from "@/server/services/rate-limit-db";
import { normalizeToE164 } from "@/lib/phone";
import { parseDateInput, resolveCampusIdByName } from "@/server/services/people";

/**
 * Public "directory join" links.
 *
 * A church admin generates ONE shareable link and posts it in a WhatsApp
 * group, bulletin, or flyer. Anyone who opens it can add themselves to the
 * church's People directory — name, phone, email, birthday, wedding
 * anniversary, address and parish. No account, no password, no portal access
 * is created: the submission lands as a Person record (lifecycle "guest")
 * that the church can follow up with.
 *
 * Storage (no schema migration): the link rows live in
 * `Organization.settings` under `directoryInvites` as a JSON array of
 * `{ id, tokenHash, createdAt, expiresAt, revokedAt, label, createdBy }`.
 * Only the SHA-256 hash of the token is stored. The token itself is
 * `<orgId>.<random>`, so acceptance is a single org lookup.
 */

type Meta = { ip?: string; userAgent?: string };

const SETTINGS_KEY = "directoryInvites";
const DEFAULT_TTL_DAYS = 90;
const MAX_TTL_DAYS = 365;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Keep at most this many stored links per org (oldest pruned first). */
const MAX_STORED = 25;

type OrgSettings = Record<string, unknown>;

interface StoredDirectoryInvite {
  id: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  label?: string;
  createdBy?: string;
}

export interface DirectoryInviteRow {
  id: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  label?: string;
  /** Convenience for the UI: still usable right now? */
  active: boolean;
}

export interface DirectoryInviteCreated extends DirectoryInviteRow {
  link: string;
}

function requireManage(user: SessionUser) {
  if (!can(user, "admin.manage")) {
    throw forbidden('Requires "admin.manage" permission (Manage roles & access).');
  }
}

function parseSettings(raw: string | null): OrgSettings {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readInvites(settings: OrgSettings): StoredDirectoryInvite[] {
  const raw = settings[SETTINGS_KEY];
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is StoredDirectoryInvite =>
    !!x && typeof x === "object" &&
    typeof (x as StoredDirectoryInvite).id === "string" &&
    typeof (x as StoredDirectoryInvite).tokenHash === "string",
  );
}

function isActive(entry: StoredDirectoryInvite, now = Date.now()): boolean {
  if (entry.revokedAt) return false;
  if (entry.expiresAt && new Date(entry.expiresAt).getTime() <= now) return false;
  return true;
}

function toRow(entry: StoredDirectoryInvite, now = Date.now()): DirectoryInviteRow {
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    revokedAt: entry.revokedAt,
    label: entry.label,
    active: isActive(entry, now),
  };
}

/** Split `<orgId>.<secret>` — returns null when malformed. */
function parseToken(token: string): { orgId: string; token: string } | null {
  const t = String(token ?? "");
  const dot = t.indexOf(".");
  if (dot <= 0 || dot >= t.length - 8) return null;
  const orgId = t.slice(0, dot);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(orgId)) return null;
  return { orgId, token: t };
}

/** Create a new shareable directory-join link. Admin only. */
export async function createDirectoryInvite(
  user: SessionUser,
  input: { label?: string; ttlDays?: number },
  meta: Meta,
  origin: string,
): Promise<DirectoryInviteCreated> {
  requireManage(user);

  if (await rateLimitedDb(`dir_invite|${user.userId}`, 30, 60 * 60 * 1000)) {
    throw badRequest("Too many join links generated. Try again in an hour.");
  }

  const org = await db.organization.findUnique({
    where: { id: user.orgId },
    select: { settings: true },
  });
  if (!org) throw notFound("Organization not found.");

  const ttlDays = Math.min(
    Math.max(Number.isFinite(input.ttlDays) && input.ttlDays ? Math.trunc(input.ttlDays) : DEFAULT_TTL_DAYS, 1),
    MAX_TTL_DAYS,
  );
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlDays * 24 * 3600 * 1000);

  const secret = randomBytes(24).toString("hex");
  const token = `${user.orgId}.${secret}`;
  const entry: StoredDirectoryInvite = {
    id: randomBytes(9).toString("hex"),
    tokenHash: sha256(token),
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    revokedAt: null,
    label: input.label?.trim() || undefined,
    createdBy: user.name || user.email,
  };

  const settings = parseSettings(org.settings);
  // Prune revoked/expired links and cap the list so settings stay small.
  const kept = readInvites(settings).filter((e) => isActive(e));
  const next = [...kept, entry].slice(-MAX_STORED);
  settings[SETTINGS_KEY] = next;
  await db.organization.update({ where: { id: user.orgId }, data: { settings: JSON.stringify(settings) } });

  await audit({
    orgId: user.orgId,
    actor: user,
    action: "directory_invite.create",
    entityType: "organization",
    entityId: user.orgId,
    after: { id: entry.id, label: entry.label ?? null, expiresAt: entry.expiresAt },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return { ...toRow(entry, now.getTime()), link: `${origin}/join-us/${token}` };
}

/** List the org's directory-join links (newest first). Admin only. */
export async function listDirectoryInvites(user: SessionUser): Promise<DirectoryInviteRow[]> {
  requireManage(user);
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { settings: true } });
  if (!org) throw notFound("Organization not found.");
  const now = Date.now();
  return readInvites(parseSettings(org.settings))
    .slice()
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .map((e) => toRow(e, now));
}

/** Revoke a directory-join link. Admin only. Idempotent. */
export async function revokeDirectoryInvite(user: SessionUser, id: string, meta: Meta): Promise<{ revoked: boolean }> {
  requireManage(user);
  const org = await db.organization.findUnique({ where: { id: user.orgId }, select: { settings: true } });
  if (!org) throw notFound("Organization not found.");
  const settings = parseSettings(org.settings);
  const list = readInvites(settings);
  const idx = list.findIndex((e) => e.id === id);
  if (idx === -1) throw notFound("Join link not found.");
  if (!list[idx].revokedAt) list[idx].revokedAt = new Date().toISOString();
  settings[SETTINGS_KEY] = list;
  await db.organization.update({ where: { id: user.orgId }, data: { settings: JSON.stringify(settings) } });
  await audit({
    orgId: user.orgId,
    actor: user,
    action: "directory_invite.revoke",
    entityType: "organization",
    entityId: user.orgId,
    after: { id },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { revoked: true };
}

export interface DirectoryInvitePreview {
  valid: boolean;
  message?: string;
  orgName?: string;
  orgSlug?: string;
  label?: string | null;
}

async function loadInvite(token: string) {
  const parsed = parseToken(token);
  if (!parsed) return null;
  const org = await db.organization.findFirst({
    where: { id: parsed.orgId, deletedAt: null },
    select: { id: true, name: true, slug: true, status: true, settings: true },
  });
  if (!org || !["active", "pending_verification"].includes(org.status)) return null;
  const entry = readInvites(parseSettings(org.settings)).find((e) => e.tokenHash === sha256(parsed.token));
  if (!entry || !isActive(entry)) return null;
  return { org, entry, token: parsed.token };
}

/** Public preview for the join page. Reveals only the church name. */
export async function getDirectoryInvite(token: string): Promise<DirectoryInvitePreview> {
  if (!token || token.length > 256) return { valid: false, message: "This link is invalid or expired." };
  const found = await loadInvite(token);
  if (!found) return { valid: false, message: "This join link is invalid, expired, or turned off." };
  return {
    valid: true,
    orgName: found.org.name,
    orgSlug: found.org.slug,
    label: found.entry.label ?? null,
  };
}

export interface DirectoryJoinInput {
  name?: string;
  email?: string;
  phone?: string;
  birthdate?: string; // yyyy-mm-dd
  weddingAnniversary?: string; // yyyy-mm-dd
  address?: string;
  parish?: string;
}

export interface DirectoryJoinResult {
  ok: true;
  personId: string;
  orgName: string;
  /** True when the person already existed and was updated instead of added. */
  existing: boolean;
}

/**
 * Accept a public join link: add (or update) a Person in the church directory.
 * No user account, membership, or session is created.
 */
export async function acceptDirectoryInvite(
  token: string,
  input: DirectoryJoinInput,
  meta: Meta,
): Promise<DirectoryJoinResult> {
  if (await rateLimitedDb(`dir_join|${meta.ip ?? "unknown"}`, 20, 10 * 60 * 1000)) {
    throw badRequest("Too many submissions from this network. Please try again in a few minutes.");
  }

  const found = await loadInvite(token);
  if (!found) throw badRequest("This join link is invalid, expired, or turned off.");
  const orgId = found.org.id;

  const name = String(input?.name ?? "").trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 120) throw badRequest("Enter your full name.");

  const email = String(input?.email ?? "").trim().toLowerCase();
  if (email && !EMAIL_RE.test(email)) throw badRequest("Enter a valid email address, or leave it blank.");
  const phone = String(input?.phone ?? "").trim();
  const address = String(input?.address ?? "").trim();
  const parish = String(input?.parish ?? "").trim();

  const birthdate = parseDateInput(input?.birthdate, "Birthday");
  const weddingAnniversary = parseDateInput(input?.weddingAnniversary, "Wedding anniversary");

  const [firstName, ...rest] = name.split(" ");
  const lastName = rest.join(" ");

  // Match an existing directory record when we have a strong identifier.
  const existing = email
    ? await db.person.findFirst({ where: { orgId, email, deletedAt: null }, select: { id: true, custom: true, directoryPrivacy: true } })
    : phone
      ? await db.person.findFirst({ where: { orgId, phone, deletedAt: null }, select: { id: true, custom: true, directoryPrivacy: true } })
      : null;

  // Merge address/parish into the custom JSON blob (core Person has no column).
  const custom: Record<string, unknown> = {};
  if (existing?.custom) {
    try {
      const parsedCustom = JSON.parse(existing.custom);
      if (parsedCustom && typeof parsedCustom === "object" && !Array.isArray(parsedCustom)) {
        Object.assign(custom, parsedCustom);
      }
    } catch {
      /* ignore malformed legacy JSON */
    }
  }
  if (address) custom.address = address;
  if (parish) custom.parish = parish;
  const customJson = Object.keys(custom).length > 0 ? JSON.stringify(custom) : undefined;
  const homeCampusId = parish ? await resolveCampusIdByName(orgId, parish) : undefined;

  // A public join is an explicit opt-in to the directory; merge with any
  // privacy choices already on record instead of clobbering them.
  const privacy: Record<string, unknown> = {};
  if (existing?.directoryPrivacy) {
    try {
      const parsed = JSON.parse(existing.directoryPrivacy);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) Object.assign(privacy, parsed);
    } catch {
      /* ignore malformed legacy JSON */
    }
  }
  if (email) privacy.email = true;
  if (phone) privacy.phone = true;
  if (birthdate) privacy.birthday = true;
  if (weddingAnniversary) privacy.anniversary = true;
  if (address) privacy.address = true;
  const privacyJson = JSON.stringify(privacy);

  if (existing) {
    await db.person.update({
      where: { id: existing.id },
      data: {
        // Only fill blanks/refresh what the visitor actually provided.
        ...(email ? { email } : {}),
        ...(phone ? { phone, phoneE164: normalizeToE164(phone) ?? undefined } : {}),
        ...(birthdate ? { birthdate } : {}),
        ...(weddingAnniversary ? { weddingAnniversary } : {}),
        ...(customJson ? { custom: customJson } : {}),
        ...(homeCampusId ? { homeCampusId } : {}),
        ...(Object.keys(privacy).length > 0 ? { directoryPrivacy: privacyJson } : {}),
      },
    });
    await audit({
      orgId,
      actorLabel: name,
      actorType: "system",
      action: "directory_invite.join_existing",
      entityType: "person",
      entityId: existing.id,
      after: { via: "directory_invite", hasEmail: !!email, hasPhone: !!phone },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return { ok: true, personId: existing.id, orgName: found.org.name, existing: true };
  }

  const person = await db.person.create({
    data: {
      orgId,
      firstName: firstName || name,
      lastName: lastName || "-",
      email: email || undefined,
      phone: phone || undefined,
      phoneE164: phone ? normalizeToE164(phone) ?? undefined : undefined,
      birthdate: birthdate ?? undefined,
      weddingAnniversary: weddingAnniversary ?? undefined,
      status: "active",
      lifecycleStage: "guest",
      source: "other",
      firstVisitAt: new Date(),
      custom: customJson,
      homeCampusId,
      ...(Object.keys(privacy).length > 0 ? { directoryPrivacy: privacyJson } : {}),
    },
    select: { id: true },
  });

  await audit({
    orgId,
    actorLabel: name,
    actorType: "system",
    action: "directory_invite.join",
    entityType: "person",
    entityId: person.id,
    after: { via: "directory_invite", hasEmail: !!email, hasPhone: !!phone, hasBirthday: !!birthdate },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return { ok: true, personId: person.id, orgName: found.org.name, existing: false };
}
