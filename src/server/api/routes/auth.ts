import { route } from "@/server/api/router";
import { ensureFirstRunBootstrap } from "@/server/bootstrap";
import {
  login, revokeSession, SESSION_COOKIE, issueSessionForUser, hashPassword, sha256,
} from "@/server/auth";
import { db } from "@/server/db";
import {
  badRequest, jsonOk, authCookieHeader, clearAuthCookieHeaders, jsonWithCookies, isSecureRequest,
} from "@/server/http";
import { audit } from "@/server/audit";
import { optStr } from "@/server/api/body";
import { rateLimitedDb } from "@/server/services/rate-limit-db";
import { decryptField } from "@/server/services/tenant/crypto";
import { verifyTotp, hashRecoveryCode } from "@/server/services/totp";
import { deliverEmail } from "@/server/services/integrations";
import {
  acceptImpersonationTicket, IMPERSONATION_AMR, IMPERSONATOR_COOKIE,
  impersonatorCookieValue, readImpersonator, partnerConsoleUrl,
} from "@/server/services/impersonation";
import { getMemberInvite, acceptMemberInvite } from "@/server/services/member-invites";
import { getDirectoryInvite, acceptDirectoryInvite } from "@/server/services/directory-invites";
import { randomBytes } from "crypto";

/**
 * Auth routes: login / logout / me (pre-existing) + magic-link sign-in and
 * password reset (added with the premium auth redesign). All new endpoints
 * are public and enumeration-safe: responses never reveal whether an email
 * exists. Tokens are stored hashed (sha256), single-use, 15-minute TTL.
 *
 * NOTE ON DELIVERY: this sandbox build has no outbound mail provider wired,
 * so the one-time link is returned to the requesting client as `devLink`
 * (the UI shows it as a clickable one-time link). In a hosted deployment the
 * same token would be emailed instead and `devLink` removed — the token
 * lifecycle is production-grade already.
 */

const TOKEN_TTL_MS = 15 * 60 * 1000;
const SESSION_COOKIE_MAX_AGE = 30 * 24 * 3600;
// SECURITY: returning a raw one-time token in the JSON body is a dev-only
// convenience for the sandbox (the UI shows it as a clickable link). In a
// hosted deployment this would let anyone who knows an email sign in as that
// user, so production must never disclose the token.
const DEV_LINKS = process.env.NODE_ENV !== "production";

/** Session cookie for THIS request — embedded-preview safe (see http.ts). */
function sessionCookie(sessionId: string, req: Request): string {
  return authCookieHeader(SESSION_COOKIE, sessionId, SESSION_COOKIE_MAX_AGE, isSecureRequest(req));
}

/** Companion cookie carrying the partner label for the support banner. */
function impersonatorCookie(label: string, partnerUserId: string, req: Request): string {
  return authCookieHeader(
    IMPERSONATOR_COOKIE,
    impersonatorCookieValue(label, partnerUserId),
    8 * 3600, // matches the support session lifetime
    isSecureRequest(req),
  );
}

/** Bare redirect (used by the ticket-accept navigation). */
function redirectTo(path: string): Response {
  return new Response(null, { status: 302, headers: { Location: path } });
}

/** Shared, DB-backed throttle for public auth endpoints (survives restarts). */
function rateLimited(key: string, max = 5, windowMs = 15 * 60 * 1000): Promise<boolean> {
  return rateLimitedDb(key, max, windowMs);
}

type TokenPurpose = "magic_login" | "password_reset" | "mfa_challenge";

/** Create a single-use token for a user; returns the raw token. */
export async function createAuthToken(userId: string, purpose: TokenPurpose, ttlMs = TOKEN_TTL_MS): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.authToken.create({
    data: {
      userId,
      purpose,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + ttlMs),
    },
  });
  return token;
}

/** Consume a valid token of the given purpose → owning user, else null. */
async function consumeAuthToken(token: string, purpose: TokenPurpose) {
  if (!token || token.length > 128) return null;
  const record = await db.authToken.findFirst({
    where: { tokenHash: sha256(token), purpose, usedAt: null, expiresAt: { gt: new Date() } },
    include: { user: true },
    orderBy: { createdAt: "desc" },
  });
  if (!record || record.user.status !== "active") return null;
  // ATOMIC claim — find-then-update lets two concurrent verifies both succeed
  // (double-spend of a one-time token). The conditional updateMany wins for
  // exactly one caller; the loser gets null ("invalid, already used").
  const claimed = await db.authToken.updateMany({
    where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (claimed.count === 0) return null;
  return record.user;
}

/** Absolute app origin for links in outbound email. */
export function appOrigin(req: Request): string {
  const configured = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
  return (configured || new URL(req.url).origin).replace(/\/+$/, "");
}

/**
 * Email a one-time sign-in/reset link through the church's configured SMTP
 * integration. Silently no-ops when the user has no org or SMTP is inactive,
 * so callers stay enumeration-safe.
 */
async function emailAuthLink(
  userId: string,
  email: string,
  purpose: "magic_login" | "password_reset",
  token: string,
  origin: string,
): Promise<boolean> {
  const membership = await db.membership.findFirst({
    where: { userId },
    select: { orgId: true, org: { select: { name: true } } },
  });
  if (!membership) return false;
  const link = `${origin}/?${purpose === "magic_login" ? "magic" : "reset"}=${token}`;
  const church = membership.org?.name || "ChurchOS";
  const subject = purpose === "magic_login"
    ? `Your ${church} sign-in link`
    : `Reset your ${church} password`;
  const intro = purpose === "magic_login"
    ? "Use the link below to sign in. It expires in 15 minutes and can only be used once."
    : "Use the link below to choose a new password. It expires in 15 minutes and can only be used once.";
  const text = `${intro}\n\n${link}\n\nIf you did not request this, you can safely ignore this email.`;
  const html = `<p>${intro}</p><p><a href="${link}">${link}</a></p><p>If you did not request this, you can safely ignore this email.</p>`;
  const result = await deliverEmail(membership.orgId, email, subject, text, html);
  if (!result.ok) {
    console.error("[auth] one-time link email failed:", { purpose, orgId: membership.orgId, error: result.error });
  }
  return result.ok;
}

export function registerAuthRoutes() {
  route({
    method: "POST",
    pattern: "auth/login",
    isPublic: true,
    handler: async (ctx) => {
      // B4 boundary validation — narrow untrusted body values before domain code.
      const email = optStr(ctx.body?.email);
      const password = optStr(ctx.body?.password);
      if (!email || !password) throw badRequest("Email and password are required.");
      // Per-account lockout alone cannot stop credential stuffing across many
      // accounts — throttle by source IP too.
      if (await rateLimited(`login|${ctx.ip ?? "unknown"}`, 30, 5 * 60 * 1000)) {
        return jsonOk({ error: "rate_limited", message: "Too many sign-in attempts from this address. Try again in a few minutes." }, { status: 429 });
      }
      const result = await login(email, password, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined });
      if (result.mfaRequired) {
        // Password verified, second factor outstanding. A short-lived, hashed,
        // single-use challenge is the ONLY thing returned — no session, no user.
        const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() }, select: { id: true } });
        if (!user) return jsonOk({ error: "invalid_credentials", message: "Invalid email or password." }, { status: 401 });
        const challenge = await createAuthToken(user.id, "mfa_challenge", 5 * 60 * 1000);
        return jsonOk({ mfaRequired: true, challenge });
      }
      if (!result.ok || !result.sessionId) {
        return jsonOk({ error: "invalid_credentials", message: result.error }, { status: 401 });
      }
      return jsonWithCookies({ user: result.user }, [sessionCookie(result.sessionId, ctx.req)]);
    },
  });

  // ── Magic link sign-in ────────────────────────────────────────────────────
  route({
    method: "POST",
    pattern: "auth/magic-link",
    isPublic: true,
    handler: async (ctx) => {
      const email = String(ctx.body?.email ?? "").trim().toLowerCase();
      if (!email) throw badRequest("Email is required.");
      if (await rateLimited(`magic|${ctx.ip ?? "unknown"}|${email}`)) {
        return jsonOk({ ok: true, message: "If that email has access, a sign-in link is on its way." });
      }
      // Bootstrap first so a fresh hosted deployment can sign in by magic link.
      await ensureFirstRunBootstrap();
      const user = await db.user.findUnique({ where: { email } });
      let devLink: string | undefined;
      if (user && user.status === "active") {
        const token = await createAuthToken(user.id, "magic_login");
        if (DEV_LINKS) {
          devLink = `/?magic=${token}`;
        } else {
          await emailAuthLink(user.id, user.email, "magic_login", token, appOrigin(ctx.req));
        }
      }
      // Enumeration-safe: identical shape whether or not the account exists.
      return jsonOk({
        ok: true,
        message: "If that email has access, a one-time sign-in link has been sent. It expires in 15 minutes.",
        devLink,
      });
    },
  });

  route({
    method: "POST",
    pattern: "auth/magic-verify",
    isPublic: true,
    handler: async (ctx) => {
      const token = String(ctx.body?.token ?? "");
      const user = await consumeAuthToken(token, "magic_login");
      if (!user) return jsonOk({ error: "invalid_token", message: "This sign-in link is invalid, already used, or expired." }, { status: 400 });
      // A magic link proves email possession only — never bypass 2FA.
      if (user.twoFactorEnabled) {
        const challenge = await createAuthToken(user.id, "mfa_challenge", 5 * 60 * 1000);
        return jsonOk({ mfaRequired: true, challenge });
      }
      const result = await issueSessionForUser(user, "magic", "auth.login_magic", {
        ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined,
      });
      if (!result.ok || !result.sessionId) {
        return jsonOk({ error: "signin_blocked", message: result.error }, { status: 401 });
      }
      return jsonWithCookies({ user: result.user }, [sessionCookie(result.sessionId, ctx.req)]);
    },
  });

  // ── Second-factor verification ────────────────────────────────────────────
  route({
    method: "POST",
    pattern: "auth/2fa/verify",
    isPublic: true,
    handler: async (ctx) => {
      const challenge = String(ctx.body?.challenge ?? "");
      const code = String(ctx.body?.code ?? "");
      const recovery = String(ctx.body?.recoveryCode ?? "");
      if (!challenge || (!code && !recovery)) throw badRequest("A challenge and a code are required.");
      if (await rateLimited(`2fa|${ctx.ip ?? "unknown"}`, 8, 5 * 60 * 1000)) {
        return jsonOk({ error: "rate_limited", message: "Too many code attempts. Try again in a few minutes." }, { status: 429 });
      }
      const user = await consumeAuthToken(challenge, "mfa_challenge");
      if (!user) return jsonOk({ error: "invalid_token", message: "This verification challenge is invalid or expired." }, { status: 400 });

      let verified = false;
      const secret = decryptField(user.twoFactorSecretEnc ?? null);
      if (secret && code && verifyTotp(secret, code)) verified = true;
      if (!verified && recovery) {
        const hashes = (() => { try { return JSON.parse(user.twoFactorRecoveryHashes ?? "[]") as string[]; } catch { return [] as string[]; } })();
        const idx = hashes.indexOf(hashRecoveryCode(recovery));
        if (idx >= 0) {
          hashes.splice(idx, 1); // single use
          await db.user.update({ where: { id: user.id }, data: { twoFactorRecoveryHashes: JSON.stringify(hashes) } });
          verified = true;
        }
      }
      if (!verified) return jsonOk({ error: "invalid_code", message: "That code is incorrect. Check your authenticator or use a recovery code." }, { status: 400 });

      const result = await issueSessionForUser(user, "totp", "auth.login_2fa", {
        ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined,
      });
      if (!result.ok || !result.sessionId) {
        return jsonOk({ error: "signin_blocked", message: result.error }, { status: 401 });
      }
      return jsonWithCookies({ user: result.user }, [sessionCookie(result.sessionId, ctx.req)]);
    },
  });

  // ── Password reset ────────────────────────────────────────────────────────
  route({
    method: "POST",
    pattern: "auth/forgot-password",
    isPublic: true,
    handler: async (ctx) => {
      const email = String(ctx.body?.email ?? "").trim().toLowerCase();
      if (!email) throw badRequest("Email is required.");
      if (await rateLimited(`reset|${ctx.ip ?? "unknown"}|${email}`)) {
        return jsonOk({ ok: true, message: "If that email has access, a reset link is on its way." });
      }
      const user = await db.user.findUnique({ where: { email } });
      let devLink: string | undefined;
      if (user && user.status === "active") {
        const token = await createAuthToken(user.id, "password_reset");
        if (DEV_LINKS) {
          devLink = `/?reset=${token}`;
        } else {
          await emailAuthLink(user.id, user.email, "password_reset", token, appOrigin(ctx.req));
        }
      }
      return jsonOk({
        ok: true,
        message: "If that email has access, a password-reset link has been sent. It expires in 15 minutes.",
        devLink,
      });
    },
  });

  route({
    method: "POST",
    pattern: "auth/reset-password",
    isPublic: true,
    handler: async (ctx) => {
      const token = String(ctx.body?.token ?? "");
      const password = String(ctx.body?.password ?? "");
      if (password.length < 8) throw badRequest("New password must be at least 8 characters.");
      const user = await consumeAuthToken(token, "password_reset");
      if (!user) return jsonOk({ error: "invalid_token", message: "This reset link is invalid, already used, or expired." }, { status: 400 });
      await db.user.update({
        where: { id: user.id },
        data: {
          passwordHash: hashPassword(password),
          failedAttempts: 0,
          lockedUntil: null,
          mustChangePassword: false,
        },
      });
      // Security: any existing session is invalidated after a reset.
      await db.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      const membership = await db.membership.findFirst({ where: { userId: user.id } });
      await audit({
        orgId: membership?.orgId ?? "system",
        actor: { membershipId: membership?.id ?? null, name: user.email },
        actorType: "user",
        action: "auth.password_reset",
        entityType: "user",
        entityId: user.id,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
      });
      return jsonOk({ ok: true, message: "Password updated. You can now sign in with your new password." });
    },
  });

  route({
    method: "POST",
    pattern: "auth/logout",
    // Public ON PURPOSE: signing out with an already-expired/revoked session
    // must still clear the cookie server-side (previously it 401'd before the
    // clear header was sent, leaving the dead cookie in the browser).
    isPublic: true,
    handler: async (ctx) => {
      if (ctx.user) {
        await revokeSession(ctx.user.sessionId);
        await audit({
          orgId: ctx.user.orgId,
          actor: ctx.user,
          action: "auth.logout",
          entityType: "user",
          entityId: ctx.user.userId,
          ip: ctx.ip,
          userAgent: ctx.userAgent,
        });
      }
      // Clear BOTH jar variants (legacy Lax + partitioned CHIPS) so a stale
      // cookie can never survive logout (see http.ts clearAuthCookieHeaders).
      return jsonWithCookies({ ok: true }, clearAuthCookieHeaders(SESSION_COOKIE, ctx.req));
    },
  });

  // ── Partner support sign-in (impersonation) ────────────────────────────────
  // Two-step ticket exchange so it works regardless of which host the partner
  // console is served from (cookies are host-scoped). See
  // services/impersonation.ts for the security properties.
  route({
    method: "GET",
    pattern: "auth/impersonation/accept",
    isPublic: true,
    handler: async (ctx) => {
      if (await rateLimited(`imp_accept|${ctx.ip ?? "unknown"}`, 20, 5 * 60 * 1000)) {
        return redirectTo("/?impersonation=error");
      }
      const result = await acceptImpersonationTicket(ctx.query.get("ticket") ?? "", {
        ip: ctx.ip ?? undefined,
        userAgent: ctx.userAgent ?? undefined,
      });
      if (!result) return redirectTo("/?impersonation=error");
      const headers = new Headers({ Location: "/" });
      headers.append("set-cookie", sessionCookie(result.sessionId, ctx.req));
      headers.append("set-cookie", impersonatorCookie(result.partnerLabel, result.partnerUserId, ctx.req));
      return new Response(null, { status: 302, headers });
    },
  });

  route({
    method: "POST",
    pattern: "auth/impersonation/exit",
    // Authenticated ON PURPOSE: only the live support session may end itself.
    handler: async (ctx) => {
      if (!ctx.user || ctx.user.amr !== IMPERSONATION_AMR) {
        throw badRequest("No support session to exit.");
      }
      await revokeSession(ctx.user.sessionId);
      const label = readImpersonator(ctx.req)?.label ?? ctx.user.email;
      await audit({
        orgId: ctx.user.orgId,
        actorLabel: label,
        actorType: "support",
        action: "auth.impersonate_end",
        entityType: "user",
        entityId: ctx.user.userId,
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      return jsonWithCookies(
        { ok: true, redirectTo: partnerConsoleUrl() },
        [
          ...clearAuthCookieHeaders(SESSION_COOKIE, ctx.req),
          ...clearAuthCookieHeaders(IMPERSONATOR_COOKIE, ctx.req),
        ],
      );
    },
  });

  // ── Member invites (accept side; sending lives in the access routes) ──────
  route({
    method: "GET",
    pattern: "auth/invites/:token",
    isPublic: true,
    handler: async (ctx) => {
      // Preview is token-gated (256-bit, unguessable) but throttled anyway so
      // a stolen link can't be farmed for org/email enumeration at speed.
      if (await rateLimited(`invite_preview|${ctx.ip ?? "unknown"}`, 30, 5 * 60 * 1000)) {
        return jsonOk({ valid: false, message: "Too many attempts. Try again in a few minutes." }, { status: 429 });
      }
      return getMemberInvite(ctx.params.token);
    },
  });

  route({
    method: "POST",
    pattern: "auth/invites/:token",
    isPublic: true,
    handler: async (ctx) => {
      if (await rateLimited(`invite_accept|${ctx.ip ?? "unknown"}`, 10, 5 * 60 * 1000)) {
        return jsonOk({ error: "rate_limited", message: "Too many attempts. Try again in a few minutes." }, { status: 429 });
      }
      const result = await acceptMemberInvite(
        ctx.params.token,
        {
          name: optStr(ctx.body?.name),
          password: optStr(ctx.body?.password),
          birthdate: optStr(ctx.body?.birthdate),
          weddingAnniversary: optStr(ctx.body?.weddingAnniversary),
          phone: optStr(ctx.body?.phone),
          address: optStr(ctx.body?.address),
          parish: optStr(ctx.body?.parish),
        },
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      );
      return jsonWithCookies({ user: result.user }, [sessionCookie(result.sessionId, ctx.req)]);
    },
  });

  // ── Public directory-join links (no account created) ─────────────────────
  route({
    method: "GET",
    pattern: "auth/directory-invites/:token",
    isPublic: true,
    handler: async (ctx) => {
      if (await rateLimited(`dir_invite_preview|${ctx.ip ?? "unknown"}`, 60, 5 * 60 * 1000)) {
        return jsonOk({ valid: false, message: "Too many attempts. Try again in a few minutes." }, { status: 429 });
      }
      return getDirectoryInvite(ctx.params.token);
    },
  });

  route({
    method: "POST",
    pattern: "auth/directory-invites/:token",
    isPublic: true,
    handler: async (ctx) => {
      if (await rateLimited(`dir_invite_join|${ctx.ip ?? "unknown"}`, 10, 10 * 60 * 1000)) {
        return jsonOk({ ok: false, message: "Too many submissions. Try again in a few minutes." }, { status: 429 });
      }
      const result = await acceptDirectoryInvite(
        ctx.params.token,
        {
          name: optStr(ctx.body?.name),
          email: optStr(ctx.body?.email),
          phone: optStr(ctx.body?.phone),
          birthdate: optStr(ctx.body?.birthdate),
          weddingAnniversary: optStr(ctx.body?.weddingAnniversary),
          address: optStr(ctx.body?.address),
          parish: optStr(ctx.body?.parish),
        },
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      );
      return { ok: true, orgName: result.orgName, existing: result.existing };
    },
  });

  route({
    method: "GET",
    pattern: "auth/me",
    permission: "",
    handler: async (ctx) => {
      // Support sessions carry the partner label for the in-app banner. The
      // session's `amr` is the server-side truth; the companion cookie only
      // decorates it (never grants anything on its own).
      if (ctx.user && ctx.user.amr === IMPERSONATION_AMR) {
        return {
          user: {
            ...ctx.user,
            impersonator: { label: readImpersonator(ctx.req)?.label ?? "ChurchOS support" },
          },
        };
      }
      return { user: ctx.user };
    },
  });
}
