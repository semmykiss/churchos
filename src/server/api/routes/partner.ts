import { z } from "zod";
import { route } from "@/server/api/router";
import { partnerLogin, revokePartnerSession, PARTNER_COOKIE } from "@/server/partner-auth";
import {
  badRequest, forbidden, jsonOk, authCookieHeader, clearAuthCookieHeaders, jsonWithCookies, isSecureRequest,
} from "@/server/http";
import { withIdempotency } from "@/server/services/idempotency";
import { listBackupsByOrg, readBackupFile, runBackup } from "@/server/services/backup";
import {
  ipEmailLockRemaining, ipFailureRateExceeded, recordLoginFailure, clearLoginFailures,
} from "@/server/services/partner-login-guard";
import { optNum, optObj, optStr } from "@/server/api/body";
import {
  LICENSE_STATUSES,
  partnerOverview,
  partnerPlans,
  listTenants,
  getTenant,
  createTenant,
  resetTenantMemberPassword,
  setTenantStatus,
  tenantDeletePreview,
  softDeleteTenant,
  listLicenses,
  getLicense,
  issueLicense,
  updateLicense,
  revealLicenseKey,
  tenantBackupsOverview,
  resendTenantInvite,
  exportLicensesCsv,
} from "@/server/services/partner";
import {
  listPartnerUsers,
  createPartnerUser,
  updatePartnerUser,
  changeOwnPassword,
} from "@/server/services/partner-users";
import type { PartnerPrincipal } from "@/server/partner-auth";
import { createImpersonationTicket, platformOrigin } from "@/server/services/impersonation";

/**
 * Partner console routes (backend only). All paths are prefixed partner/.
 * Guarding happens in the router: partner/* (except login) requires a valid
 * partner session cookie — church-tenant sessions are never accepted here.
 */
/** Partner console cookie — church-tenant sessions are never accepted here.
 *  Embedded-preview safe: SameSite=None; Secure; Partitioned over HTTPS
 *  (same treatment as the church session cookie, see http.ts). */
function partnerCookie(sessionId: string, req: Request) {
  return authCookieHeader(PARTNER_COOKIE, sessionId, 7 * 24 * 3600, isSecureRequest(req));
}

function actor(ctx: { partner: PartnerPrincipal | null; ip: string | null; userAgent: string | null; requestId: string }) {
  return {
    label: ctx.partner?.email ?? "partner",
    partnerUserId: ctx.partner?.partnerUserId,
    sessionId: ctx.partner?.sessionId,
    requestId: ctx.requestId,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  };
}

/**
 * Login body contract (Zod, strict): strings only, bounded lengths, unknown
 * fields rejected. Without this a non-string email/password reached the
 * credential check unvalidated (B4/Zod-at-every-boundary).
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LoginBody = z
  .object({
    email: z.string().trim().toLowerCase().max(254).regex(EMAIL_RE, "Invalid email address."),
    password: z.string().min(1).max(128),
  })
  .strict();

/** Identical lockout body for known and unknown accounts — no enumeration. */
function lockedResponse(secs: number): Response {
  return jsonOk(
    { error: "locked", message: `Too many attempts. Try again in ${secs}s.`, details: { retryAfterSeconds: secs } },
    { status: 429 },
  );
}

export function registerPartnerRoutes() {
  route({
    method: "POST",
    pattern: "partner/auth/login",
    isPublic: true,
    handler: async (ctx) => {
      const parsed = LoginBody.safeParse(ctx.body ?? {});
      if (!parsed.success) throw badRequest("Enter a valid email address and password.");
      const { email, password } = parsed.data;
      const ip = ctx.ip ?? "unknown";

      // 1) IP+e-mail lockout — checked FIRST, returned with the SAME body shape
      //    as the account lock, for known and unknown addresses alike (no
      //    enumeration). No DB access happens while a bucket is locked.
      const lockSecs = await ipEmailLockRemaining(ip, email);
      if (lockSecs > 0) return lockedResponse(lockSecs);
      // 2) IP failure-rate burst guard — counts FAILURES only; successful
      //    sign-ins never consume budget (partner-login-guard.ts).
      if (await ipFailureRateExceeded(ip)) {
        return jsonOk({ error: "rate_limited", message: "Too many sign-in attempts. Try again shortly." }, { status: 429 });
      }

      const result = await partnerLogin(email, password, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined });
      if (result.ok && result.sessionId) {
        await clearLoginFailures(ip, email); // success clears the bucket — failure debt never outlives a real sign-in
        return jsonWithCookies({ partner: result.partner }, [partnerCookie(result.sessionId, ctx.req)]);
      }
      if (!result.ok && result.error === "locked") {
        return lockedResponse(result.retryAfterSeconds ?? 0);
      }
      // Credential failure — recorded BEFORE responding (buckets count failures only).
      await recordLoginFailure(ip, email);
      // Generic message — never reveal whether the email or the password failed.
      return jsonOk({ error: "invalid_credentials", message: "Invalid email or password." }, { status: 401 });
    },
  });

  route({
    method: "POST",
    pattern: "partner/auth/logout",
    // PUBLIC + idempotent: logout must work even when the session is already
    // expired/absent — the guard must not 401 before the cookie gets cleared,
    // and revoking an already-revoked session is a no-op (updateMany).
    isPublic: true,
    handler: async (ctx) => {
      if (ctx.partner) await revokePartnerSession(ctx.partner.sessionId);
      return jsonWithCookies({ ok: true }, clearAuthCookieHeaders(PARTNER_COOKIE, ctx.req));
    },
  });

  route({
    method: "GET",
    pattern: "partner/auth/me",
    handler: async (ctx) => ({ partner: ctx.partner }),
  });

  route({
    method: "GET",
    pattern: "partner/plans",
    partnerPermission: "read",
    handler: async () => partnerPlans(),
  });

  route({
    method: "GET",
    pattern: "partner/overview",
    partnerPermission: "read",
    handler: async () => partnerOverview(),
  });

  route({
    method: "GET",
    pattern: "partner/tenants",
    partnerPermission: "read",
    handler: async (ctx) =>
      listTenants({
        search: ctx.query.get("search") ?? undefined,
        status: ctx.query.get("status") ?? undefined,
        page: Number(ctx.query.get("page")) || undefined,
        pageSize: Number(ctx.query.get("pageSize")) || undefined,
      }),
  });

  route({
    method: "GET",
    pattern: "partner/tenants/:id",
    partnerPermission: "read",
    handler: async (ctx) => getTenant(ctx.params.id),
  });

  // Passwordless, idempotent onboarding. The Idempotency-Key header makes a
  // retried request replay the stored response instead of creating a second
  // church; the owner's one-time invite link is inside the (stored) response.
  route({
    method: "POST",
    pattern: "partner/tenants",
    partnerPermission: "write",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required."); // router guard guarantees this — belt and braces (B2)
      const idempotencyKey = (ctx.req.headers.get("idempotency-key") ?? "").trim();
      if (!idempotencyKey) throw badRequest("Idempotency-Key header is required.");
      if (idempotencyKey.length > 200) throw badRequest("Idempotency-Key must be 200 characters or fewer.");
      const owner = optObj(ctx.body?.owner);
      const { replayed, result } = await withIdempotency(
        idempotencyKey,
        "partner/tenants",
        ctx.partner.partnerUserId, // scope the key PER PARTNER — never shared across partners
        () =>
          createTenant(
            {
              name: optStr(ctx.body?.name) ?? "",
              slug: optStr(ctx.body?.slug),
              timezone: optStr(ctx.body?.timezone),
              currency: optStr(ctx.body?.currency),
              plan: optStr(ctx.body?.plan),
              seats: optNum(ctx.body?.seats),
              termMonths: optNum(ctx.body?.termMonths),
              licenseStatus: LICENSE_STATUSES.find((s) => s === ctx.body?.licenseStatus),
              notes: optStr(ctx.body?.notes),
              owner: { name: optStr(owner?.name) ?? "", email: optStr(owner?.email) ?? "" },
            },
            actor(ctx),
          ),
      );
      if (replayed) {
        return jsonOk(result, { headers: { "x-idempotent-replay": "true" } });
      }
      return result;
    },
  });

  route({
    method: "PATCH",
    pattern: "partner/tenants/:id/status",
    partnerPermission: "write",
    handler: async (ctx) =>
      setTenantStatus(ctx.params.id, optStr(ctx.body?.status) ?? "", actor(ctx), optStr(ctx.body?.reason)),
  });

  // Re-issue the owner's one-time magic invite — rejected once the owner has
  // claimed it (single-claim onboarding; see resendTenantInvite).
  route({
    method: "POST",
    pattern: "partner/tenants/:id/resend-invite",
    partnerPermission: "write",
    handler: async (ctx) => resendTenantInvite(ctx.params.id, actor(ctx)),
  });

  // Support-initiated password reset for a church member. Write authority:
  // returns a one-time temporary password, forces a change at next sign-in and
  // revokes the member's live sessions.
  route({
    method: "POST",
    pattern: "partner/tenants/:id/users/:membershipId/reset-password",
    partnerPermission: "write",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      return resetTenantMemberPassword(ctx.params.id, ctx.params.membershipId, actor(ctx));
    },
  });

  // Support sign-in: one-time ticket that opens a church session inside the
  // tenant (target: an active admin — explicit userId or auto-picked owner).
  // The accept URL completes it on the platform host; see
  // services/impersonation.ts for the two-step design and audit trail.
  route({
    method: "POST",
    pattern: "partner/tenants/:id/impersonate",
    partnerPermission: "admin",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required."); // router guard guarantees this — belt and braces (B2)
      const { token, target } = await createImpersonationTicket(
        ctx.params.id,
        optStr(ctx.body?.userId),
        { partnerUserId: ctx.partner.partnerUserId, email: ctx.partner.email },
      );
      return {
        acceptUrl: `${platformOrigin()}/api/v1/auth/impersonation/accept?ticket=${encodeURIComponent(token)}`,
        targetName: target.name,
        targetEmail: target.email,
        expiresInSeconds: 300,
      };
    },
  });

  // deletion preview (counts shown in the confirm dialog)
  route({
    method: "GET",
    pattern: "partner/tenants/:id/delete-preview",
    partnerPermission: "read",
    handler: async (ctx) => tenantDeletePreview(ctx.params.id),
  });

  // SOFT delete — 30-day recoverable archive. The confirmation is the tenant's
  // slug (server-checked); rate-limited per partner+IP in the service.
  route({
    method: "POST",
    pattern: "partner/tenants/:id/delete",
    partnerPermission: "admin",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required."); // router guard guarantees this — belt and braces (B2)
      return softDeleteTenant(
        ctx.params.id,
        { confirmSlug: ctx.body?.confirmSlug, reason: ctx.body?.reason },
        actor(ctx),
        `${ctx.partner.partnerUserId}|${ctx.ip ?? "unknown"}`,
      );
    },
  });

  route({
    method: "GET",
    pattern: "partner/licenses",
    partnerPermission: "read",
    handler: async (ctx) =>
      listLicenses({
        status: ctx.query.get("status") ?? undefined,
        page: Number(ctx.query.get("page")) || undefined,
        pageSize: Number(ctx.query.get("pageSize")) || undefined,
      }),
  });

  // Full license table as CSV (masked keys; export is a report, not a vault).
  route({
    method: "GET",
    pattern: "partner/licenses/export",
    partnerPermission: "read",
    handler: async () => {
      const csv = await exportLicensesCsv();
      // BOM so Excel opens UTF-8 correctly
      return new Response("\uFEFF" + csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="licenses-${new Date().toISOString().slice(0, 10)}.csv"`,
          "cache-control": "no-store",
        },
      });
    },
  });

  route({
    method: "GET",
    pattern: "partner/licenses/:id",
    partnerPermission: "read",
    handler: async (ctx) => getLicense(ctx.params.id),
  });

  // Full license key — audited; list/detail views only ever carry masked keys.
  route({
    method: "POST",
    pattern: "partner/licenses/:id/reveal-key",
    partnerPermission: "admin",
    handler: async (ctx) => revealLicenseKey(ctx.params.id, actor(ctx)),
  });

  route({
    method: "POST",
    pattern: "partner/licenses",
    partnerPermission: "write",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required."); // router guard guarantees this — belt and braces (B2)
      const orgId = optStr(ctx.body?.orgId);
      if (!orgId) throw badRequest("orgId is required.");
      // Idempotent issuance — a retried request replays the stored response
      // instead of double-issuing a license (same contract as onboarding).
      const idempotencyKey = (ctx.req.headers.get("idempotency-key") ?? "").trim();
      if (!idempotencyKey) throw badRequest("Idempotency-Key header is required.");
      if (idempotencyKey.length > 200) throw badRequest("Idempotency-Key must be 200 characters or fewer.");
      const { replayed, result } = await withIdempotency(
        idempotencyKey,
        "partner/licenses",
        ctx.partner.partnerUserId, // scope the key PER PARTNER
        () =>
          issueLicense(
            {
              orgId,
              plan: optStr(ctx.body?.plan),
              seats: optNum(ctx.body?.seats),
              termMonths: optNum(ctx.body?.termMonths),
              status: LICENSE_STATUSES.find((s) => s === ctx.body?.status),
              notes: optStr(ctx.body?.notes),
            },
            actor(ctx),
          ),
      );
      if (replayed) {
        return jsonOk(result, { headers: { "x-idempotent-replay": "true" } });
      }
      return result;
    },
  });

  route({
    method: "PATCH",
    pattern: "partner/licenses/:id",
    partnerPermission: "write",
    handler: async (ctx) =>
      updateLicense(
        ctx.params.id,
        {
          plan: optStr(ctx.body?.plan),
          seats: optNum(ctx.body?.seats),
          status: LICENSE_STATUSES.find((s) => s === ctx.body?.status),
          extendMonths: optNum(ctx.body?.extendMonths),
          notes: ctx.body?.notes === null ? null : optStr(ctx.body?.notes),
          statusReason: optStr(ctx.body?.statusReason),
          expectedUpdatedAt: optStr(ctx.body?.expectedUpdatedAt),
        },
        actor(ctx),
      ),
  });

  // ── tenant backups (weekly auto + on-demand) ─────────────────────────────
  // The weekly job runs lazily when the partner console loads (partner.ts);
  // these endpoints list, run-now, and download.
  route({
    method: "GET",
    pattern: "partner/backups/overview",
    partnerPermission: "read",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      return tenantBackupsOverview();
    },
  });

  route({
    method: "GET",
    pattern: "partner/tenants/:id/backups",
    partnerPermission: "read",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      return { items: await listBackupsByOrg(ctx.params.id) };
    },
  });

  route({
    method: "POST",
    pattern: "partner/tenants/:id/backups",
    partnerPermission: "write",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      return runBackup(
        { name: ctx.partner.email },
        ctx.params.id,
        "manual",
        optStr(ctx.body?.format) === "xlsx" ? "xlsx" : "json",
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      );
    },
  });

  route({
    method: "GET",
    pattern: "partner/tenants/:id/backups/:backupId/download",
    partnerPermission: "read",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      const file = await readBackupFile(ctx.params.id, ctx.params.backupId);
      return new Response(new Uint8Array(file.content), {
        status: 200,
        headers: {
          "content-type": file.format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/json",
          "content-disposition": `attachment; filename="${file.filename}"`,
          "cache-control": "no-store",
        },
      });
    },
  });

  // ── partner team management (owner-only RBAC surface) ─────────────────────
  route({
    method: "GET",
    pattern: "partner/users",
    partnerPermission: "admin",
    handler: async () => listPartnerUsers(),
  });

  route({
    method: "POST",
    pattern: "partner/users",
    partnerPermission: "admin",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      const result = await createPartnerUser(
        {
          name: optStr(ctx.body?.name) ?? "",
          email: optStr(ctx.body?.email) ?? "",
          role: optStr(ctx.body?.role) ?? "support",
        },
        actor(ctx),
      );
      return result;
    },
  });

  route({
    method: "PATCH",
    pattern: "partner/users/:id",
    partnerPermission: "admin",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      return updatePartnerUser(
        ctx.params.id,
        { role: optStr(ctx.body?.role), status: optStr(ctx.body?.status) },
        actor(ctx),
      );
    },
  });

  // Self-service password reset — any authenticated partner (incl. readonly),
  // forced when mustChangePassword is set after a temp-password login.
  route({
    method: "POST",
    pattern: "partner/auth/change-password",
    handler: async (ctx) => {
      if (!ctx.partner) throw forbidden("Partner principal required.");
      return changeOwnPassword(
        ctx.partner.partnerUserId,
        optStr(ctx.body?.currentPassword) ?? "",
        optStr(ctx.body?.newPassword) ?? "",
        actor(ctx),
      );
    },
  });
}
