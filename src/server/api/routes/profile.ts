import { route } from "@/server/api/router";
import { db } from "@/server/db";
import { badRequest, jsonOk } from "@/server/http";
import { j } from "@/server/audit";
import { audit } from "@/server/audit";
import { hashPassword, verifyPassword } from "@/server/auth";
import { normalizeToE164 } from "@/lib/phone";
import { encryptField, decryptField } from "@/server/services/tenant/crypto";
import { generateTotpSecret, otpauthUri, verifyTotp, generateRecoveryCodes, hashRecoveryCode } from "@/server/services/totp";

/**
 * Current-user UI preferences (theme persistence for the multi-theme system).
 * The preferences blob is a JSON string column on User — additive keys merge
 * so future preferences (density, language…) can piggyback on the same field.
 *
 * People CRM view prefs (columns/density/classic-toggle) live under the
 * `peopleCrm` key — validated & merged additively, never wiping other keys.
 */
const ALLOWED_THEMES = new Set(["sanctuary-light", "midnight", "harvest", "contrast", "system"]);

const PEOPLE_CRM_VIEWS = new Set(["crm", "classic"]);
const PEOPLE_CRM_DENSITY = new Set(["default", "compact"]);
const PEOPLE_CRM_COLUMNS = new Set([
  "name", "contact", "household", "stage", "groups", "lastSeen", "age", "campus",
]);

const DASHBOARD_WIDGETS = new Set([
  "attendance", "giving", "guests", "care", "newpeople", "attention", "guests-list", "sunday", "trends",
]);
const DASHBOARD_RANGES = new Set(["7d", "30d", "90d"]);

/** Saved dashboard layout — allowlisted keys/values so a crafted body can
 *  never inject arbitrary widget ids or blow up the saved payload. */
function sanitizeDashboard(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (Array.isArray(src.widgets)) {
    const seen = new Set<string>();
    const widgets = src.widgets
      .filter((w): w is string => typeof w === "string" && DASHBOARD_WIDGETS.has(w))
      .filter((w) => !seen.has(w) && seen.add(w))
      .slice(0, DASHBOARD_WIDGETS.size);
    if (widgets.length) out.widgets = widgets;
  }
  if (typeof src.range === "string" && DASHBOARD_RANGES.has(src.range)) out.range = src.range;
  return Object.keys(out).length > 0 ? out : null;
}

function sanitizePeopleCrm(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof src.view === "string" && PEOPLE_CRM_VIEWS.has(src.view)) out.view = src.view;
  if (typeof src.density === "string" && PEOPLE_CRM_DENSITY.has(src.density)) out.density = src.density;
  if (Array.isArray(src.columns)) {
    const cols = src.columns.filter((c): c is string => typeof c === "string" && PEOPLE_CRM_COLUMNS.has(c));
    out.columns = cols;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function registerProfileRoutes() {
  route({
    method: "POST",
    pattern: "users/me/preferences",
    permission: "",
    handler: async (ctx) => {
      if (!ctx.user) throw badRequest("Sign-in required.");
      const theme = ctx.body?.theme;
      const peopleCrm = sanitizePeopleCrm(ctx.body?.peopleCrm);
      const dashboard = sanitizeDashboard(ctx.body?.dashboard);
      // At least one known preference key must be present.
      if ((theme !== undefined && (typeof theme !== "string" || !ALLOWED_THEMES.has(theme))) || (!theme && !peopleCrm && !dashboard)) {
        throw badRequest("Nothing to save - send a valid theme, peopleCrm or dashboard preference.");
      }
      const current = j<Record<string, unknown>>(ctx.user?.preferences ?? null, {});
      const next: Record<string, unknown> = { ...current };
      if (typeof theme === "string") next.theme = theme;
      if (peopleCrm) next.peopleCrm = { ...j<Record<string, unknown>>((current.peopleCrm as string | null) ?? null, {}), ...peopleCrm };
      if (dashboard) next.dashboard = { ...j<Record<string, unknown>>((current.dashboard as string | null) ?? null, {}), ...dashboard };
      await db.user.update({
        where: { id: ctx.user.userId },
        data: { preferences: JSON.stringify(next) },
      });
      return jsonOk({ ok: true, preferences: next });
    },
  });

  route({
    method: "GET",
    pattern: "users/me/preferences",
    permission: "",
    handler: async (ctx) => {
      if (!ctx.user) throw badRequest("Sign-in required.");
      return jsonOk({ preferences: j<Record<string, unknown>>(ctx.user.preferences, {}) });
    },
  });

  // ── self-service profile (My profile dialog) ───────────────────────────────

  route({
    method: "GET",
    pattern: "users/me/profile",
    permission: "",
    handler: async (ctx) => {
      const u = ctx.user!;
      const user = await db.user.findUnique({
        where: { id: u.userId },
        select: { id: true, email: true, name: true, mustChangePassword: true, createdAt: true },
      });
      if (!user) throw badRequest("Sign-in required.");
      const person = u.personId
        ? await db.person.findFirst({
            where: { id: u.personId, orgId: u.orgId, deletedAt: null },
            select: { id: true, firstName: true, lastName: true, phone: true, phoneE164: true, photoUrl: true },
          })
        : null;
      return jsonOk({
        user: { id: user.id, email: user.email, name: user.name, mustChangePassword: user.mustChangePassword, memberSince: user.createdAt },
        person: person
          ? { id: person.id, name: `${person.firstName} ${person.lastName}`.trim(), phone: person.phone, phoneE164: person.phoneE164, photoUrl: person.photoUrl }
          : null,
        roles: u.roleNames,
        org: { id: u.orgId, name: u.orgName, campus: u.campusName },
      });
    },
  });

  route({
    method: "PUT",
    pattern: "users/me/profile",
    permission: "",
    handler: async (ctx) => {
      const u = ctx.user!;
      const name = typeof ctx.body?.name === "string" ? ctx.body.name.trim() : undefined;
      const phone = typeof ctx.body?.phone === "string" ? ctx.body.phone.trim() : undefined;
      if (name === undefined && phone === undefined) throw badRequest("Nothing to update.");

      // display name — bounded, applied to the login account
      if (name !== undefined) {
        if (name.length < 2 || name.length > 80) throw badRequest("Name must be 2–80 characters.");
      }

      // phone — self-scoped to the LINKED person only; this endpoint can never
      // touch anyone else's record (no personId argument exists by design).
      let phoneE164: string | null = null;
      if (phone !== undefined) {
        if (phone === "") {
          phoneE164 = null;
        } else {
          phoneE164 = normalizeToE164(phone);
          if (!phoneE164) throw badRequest("Enter a valid phone number (e.g. 0802 123 4510).");
        }
      }

      const before = await db.user.findUnique({
        where: { id: u.userId },
        select: { name: true },
      });
      if (!before) throw badRequest("Sign-in required.");
      const beforePhone = u.personId
        ? (await db.person.findFirst({ where: { id: u.personId, orgId: u.orgId }, select: { phone: true } }))?.phone ?? null
        : null;

      await db.$transaction(async (tx) => {
        if (name !== undefined && name !== before.name) {
          await tx.user.update({ where: { id: u.userId }, data: { name } });
        }
        if (phone !== undefined && u.personId) {
          await tx.person.update({
            where: { id: u.personId },
            data: { phone: phone || null, phoneE164 },
          });
        }
      });

      await audit({
        orgId: u.orgId,
        actor: u,
        action: "profile.self_update",
        entityType: "user",
        entityId: u.userId,
        before: { name: before.name, phone: beforePhone },
        after: { name: name ?? undefined, phone: phone ?? undefined },
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      });

      return jsonOk({ ok: true, name: name ?? before.name, phone: phone ?? beforePhone });
    },
  });

  route({
    method: "POST",
    pattern: "users/me/password",
    permission: "",
    handler: async (ctx) => {
      const u = ctx.user!;
      const current = typeof ctx.body?.currentPassword === "string" ? ctx.body.currentPassword : "";
      const next = typeof ctx.body?.newPassword === "string" ? ctx.body.newPassword : "";
      if (!current) throw badRequest("Enter your current password.");
      if (next.length < 10 || next.length > 128) throw badRequest("New password must be 10–128 characters.");

      const user = await db.user.findUnique({ where: { id: u.userId }, select: { passwordHash: true, mustChangePassword: true } });
      if (!user) throw badRequest("Sign-in required.");
      if (!verifyPassword(current, user.passwordHash)) throw badRequest("Your current password is incorrect.");

      await db.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: u.userId },
          data: { passwordHash: hashPassword(next), mustChangePassword: false },
        });
        // Revoke every OTHER session — the current one stays signed in.
        await tx.session.updateMany({
          where: { userId: u.userId, revokedAt: null, id: { not: u.sessionId } },
          data: { revokedAt: new Date() },
        });
      });

      await audit({
        orgId: u.orgId,
        actor: u,
        action: "profile.password_change",
        entityType: "user",
        entityId: u.userId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      });

      return jsonOk({ ok: true });
    },
  });

  // ── Optional TOTP two-factor authentication ────────────────────────────────
  route({
    method: "GET",
    pattern: "users/me/2fa",
    permission: "",
    handler: async (ctx) => {
      const u = await db.user.findUnique({
        where: { id: ctx.user!.userId },
        select: { twoFactorEnabled: true, twoFactorRecoveryHashes: true },
      });
      return jsonOk({
        enabled: !!u?.twoFactorEnabled,
        pending: !!u?.twoFactorRecoveryHashes,
        recoveryCodesLeft: (() => { try { return (JSON.parse(u?.twoFactorRecoveryHashes ?? "[]") as string[]).length; } catch { return 0; } })(),
      });
    },
  });

  route({
    method: "POST",
    pattern: "users/me/2fa/setup",
    permission: "",
    handler: async (ctx) => {
      const secret = generateTotpSecret();
      const codes = generateRecoveryCodes();
      await db.user.update({
        where: { id: ctx.user!.userId },
        data: {
          twoFactorSecretEnc: encryptField(secret),
          twoFactorRecoveryHashes: JSON.stringify(codes.map(hashRecoveryCode)),
          twoFactorEnabled: false, // enabled only after the first valid code
        },
      });
      await audit({
        orgId: ctx.user!.orgId, actor: ctx.user!, action: "profile.2fa_setup",
        entityType: "user", entityId: ctx.user!.userId, ip: ctx.ip, userAgent: ctx.userAgent,
      });
      // Secret and recovery codes are shown ONCE — never stored in plaintext.
      return jsonOk({ secret, otpauth: otpauthUri(secret, ctx.user!.email, "ChurchOS"), recoveryCodes: codes });
    },
  });

  route({
    method: "POST",
    pattern: "users/me/2fa/enable",
    permission: "",
    handler: async (ctx) => {
      const code = String(ctx.body?.code ?? "").trim();
      if (!/^\d{6}$/.test(code)) throw badRequest("Enter the 6-digit code from your authenticator.");
      const u = await db.user.findUnique({
        where: { id: ctx.user!.userId },
        select: { twoFactorSecretEnc: true },
      });
      const secret = decryptField(u?.twoFactorSecretEnc ?? null);
      if (!secret || !verifyTotp(secret, code)) throw badRequest("That code is incorrect. Try again.");
      await db.user.update({ where: { id: ctx.user!.userId }, data: { twoFactorEnabled: true } });
      await audit({
        orgId: ctx.user!.orgId, actor: ctx.user!, action: "profile.2fa_enabled",
        entityType: "user", entityId: ctx.user!.userId, ip: ctx.ip, userAgent: ctx.userAgent,
      });
      return jsonOk({ ok: true });
    },
  });

  route({
    method: "POST",
    pattern: "users/me/2fa/disable",
    permission: "",
    handler: async (ctx) => {
      const password = String(ctx.body?.password ?? "");
      const code = String(ctx.body?.code ?? "");
      const row = await db.user.findUnique({
        where: { id: ctx.user!.userId },
        select: { passwordHash: true, twoFactorSecretEnc: true },
      });
      if (!row || !verifyPassword(password, row.passwordHash)) throw badRequest("Your password is incorrect.");
      const secret = decryptField(row.twoFactorSecretEnc ?? null);
      if (!secret || !verifyTotp(secret, code)) throw badRequest("Enter a current 6-digit code from your authenticator.");
      await db.user.update({
        where: { id: ctx.user!.userId },
        data: { twoFactorEnabled: false, twoFactorSecretEnc: null, twoFactorRecoveryHashes: null },
      });
      await audit({
        orgId: ctx.user!.orgId, actor: ctx.user!, action: "profile.2fa_disabled",
        entityType: "user", entityId: ctx.user!.userId, ip: ctx.ip, userAgent: ctx.userAgent,
      });
      return jsonOk({ ok: true });
    },
  });
}
