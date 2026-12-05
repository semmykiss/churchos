import { randomUUID } from "crypto";
import { getSessionUser, getKioskContext } from "@/server/auth";
import { getPartnerSessionUser, partnerCan, type PartnerPrincipal } from "@/server/partner-auth";
import { can, moduleLevel, type SessionUser } from "@/server/permissions";
import { ApiError, unauthorized, forbidden, notFound, jsonOk } from "@/server/http";
import { PARTNER_CSRF_HEADER } from "@/lib/api-constants";
import type { JsonRecord } from "@/server/api/body";

/**
 * API router (backend only).
 * The Next.js route at /api/v1/[...path] is a THIN adapter that delegates here.
 * Route handlers never touch cookies directly — the router resolves the session
 * and enforces declared permissions before a handler runs.
 */
export interface ApiContext {
  req: Request;
  user: SessionUser | null; // resolved church-tenant session (null unless authenticated)
  partner: PartnerPrincipal | null; // resolved vendor/partner session (for partner/* routes)
  kiosk: Awaited<ReturnType<typeof getKioskContext>>; // set for /kiosk/* routes
  params: Record<string, string>; // path params
  query: URLSearchParams;
  /** Parsed JSON body (undefined for GET). Values are UNTRUSTED client input
   *  (A7/B4) — extract them through the validators in @/server/api/body
   *  (optStr/optNum/reqStr/…) before they reach domain code. Never forward a
   *  raw value into a typed service parameter. */
  body: JsonRecord | undefined;
  ip: string | null;
  userAgent: string | null;
  /** Correlation id for this request — flows into audit rows and error logs. */
  requestId: string;
}

export type ApiHandler = (ctx: ApiContext) => Promise<unknown> | unknown;

export interface RouteDef {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  pattern: string; // e.g. "people/:id/timeline"
  permission?: string; // required permission ("" = any authenticated user)
  /** Partner-console RBAC: coarse permission ("read" | "write" | "admin") the
   *  partner principal must satisfy per partnerCan() in partner-auth.ts. */
  partnerPermission?: string;
  isPublic?: boolean; // no session needed (login, kiosk by token)
  handler: ApiHandler;
}

const routes: RouteDef[] = [];
export function route(def: RouteDef) {
  routes.push(def);
  return def;
}

export function getRoutes(): readonly RouteDef[] {
  return routes;
}

/**
 * Module ceiling for the few permission keys that intentionally span modules.
 *
 * Most permissions belong to exactly one module, so the flat-key gate already
 * matches the matrix. These keys are shared:
 *   • reports.view  — Reports and the dashboard summary widget
 *   • comms.view    — Communications and WhatsApp (a channel of Comms)
 *   • meetings.view — Meetings only, but the ladder repeats it per tier
 * A role with dashboard-only access must not inherit the whole Reports API, and
 * a WhatsApp-only role must not read SMS/email/campaigns (and vice versa).
 */
function assertModuleCeiling(user: SessionUser, segments: string[], permission: string | undefined) {
  const level = (key: string) => moduleLevel(user, key);

  if (permission === "reports.view") {
    if (segments[0] === "admin") {
      // Setup checklist: dashboard readers may see it too.
      if (level("reports") < 1 && level("dashboard") < 1) {
        throw forbidden("Reports is turned off for your role.");
      }
      return;
    }
    if (level("reports") >= 1) return;
    // The dashboard's "This Week" widget reads this single summary endpoint.
    if (segments[0] === "reports" && segments[1] === "this-week" && level("dashboard") >= 1) return;
    throw forbidden("Reports is turned off for your role.");
  }

  if (permission === "comms.view") {
    // WhatsApp is a channel module with its own switch; everything else
    // (messages, campaigns, segments, consent) belongs to Communications.
    const needed = segments[0] === "whatsapp" ? "whatsapp" : "comms";
    if (level(needed) < 1) {
      throw forbidden(`${needed === "whatsapp" ? "WhatsApp" : "Communications"} is turned off for your role.`);
    }
    return;
  }

  if (permission === "meetings.view" && level("meetings") < 1) {
    throw forbidden("Meetings is turned off for your role.");
  }

  // Shepherd AI's own surface (info, conversations, compliance views).
  if (segments[0] === "ai" && level("ai") < 1) {
    throw forbidden("Shepherd AI is turned off for your role.");
  }
}

function matchPattern(pattern: string, segments: string[]): Record<string, string> | null {
  const pp = pattern.split("/").filter(Boolean);
  if (pp.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pp.length; i++) {
    if (pp[i].startsWith(":")) {
      params[pp[i].slice(1)] = decodeURIComponent(segments[i]);
    } else if (pp[i] !== segments[i]) {
      return null;
    }
  }
  return params;
}

export async function dispatch(req: Request, segments: string[]): Promise<Response> {
  const url = new URL(req.url);
  const method = req.method.toUpperCase();

  // load module routes once (race-safe: every caller awaits the same promise)
  try {
    await registerModules();
  } catch (err) {
    // Registration failed (e.g. a broken route module import). Respond with an
    // honest 503 rather than matching an empty table (404s) or crashing with an
    // unhandled rejection. The next request retries registration.
    console.error("[api] route registration failed:", err);
    return jsonOk(
      { error: "unavailable", message: "The service is starting up. Please try again in a moment." },
      { status: 503 },
    );
  }

  let matched: { def: RouteDef; params: Record<string, string> } | null = null;
  let pathExists = false;
  for (const def of routes) {
    const params = matchPattern(def.pattern, segments);
    if (params) {
      pathExists = true;
      if (def.method === method) {
        matched = { def, params };
        break;
      }
    }
  }
  if (!matched) {
    return jsonOk({ error: "not_found", message: pathExists ? `Method ${method} not allowed.` : "Unknown API path." }, { status: 404 });
  }

  // Declared BEFORE the try so the catch handler can always reference it —
  // a ReferenceError inside the error handler would itself 500 without a body.
  const requestId = randomUUID();

  try {
    // CSRF defense-in-depth for partner/* MUTATIONS (2 layers):
    // (1) Origin allow-list — a browser always attaches an Origin header to
    //     cross-site non-GET requests; if one is present and its host differs
    //     from ours, reject before any session work. Same-site requests and
    //     non-browser clients (no Origin) are unaffected.
    // (2) Custom marker header — a cross-site attacker cannot set a custom
    //     header without passing a CORS preflight, so requiring
    //     `X-Requested-By: <PARTNER_CSRF_HEADER>` blocks forged mutations even
    //     from legacy browsers that omit Origin. The bundled client sends it
    //     automatically (lib/api.ts); non-browser clients must send it too.
    if (segments[0] === "partner" && method !== "GET" && method !== "HEAD") {
      const originHeader = req.headers.get("origin");
      if (originHeader) {
        let originHost = "";
        try {
          originHost = new URL(originHeader).host;
        } catch {
          originHost = ""; // malformed Origin → treat as cross-origin
        }
        // Behind a TLS-terminating gateway the server-visible url.host can
        // differ from the host the BROWSER actually talked to (gateways that
        // rewrite Host upstream). The client-facing host arrives in
        // X-Forwarded-Host (first hop). Accept an Origin matching EITHER —
        // a browser cannot forge Origin on cross-site requests, and
        // X-Forwarded-Host is set by our own trusted proxy layer, so a
        // cross-site attacker's Origin matches neither. Layer 2
        // (X-Requested-By below) remains mandatory for every mutation.
        const forwardedHost =
          (req.headers.get("x-forwarded-host") ?? "").split(",")[0]?.trim().toLowerCase() || "";
        const sameOrigin =
          originHost === url.host || (forwardedHost !== "" && originHost === forwardedHost);
        if (!sameOrigin) throw forbidden("Cross-origin partner request rejected.");
      }
      if (req.headers.get("x-requested-by") !== PARTNER_CSRF_HEADER) {
        throw forbidden("Missing or invalid X-Requested-By header.");
      }
    }

    // resolve session
    const cookieHeader = req.headers.get("cookie") ?? "";
    const cookies = Object.fromEntries(
      cookieHeader.split(";").map((c) => {
        const idx = c.indexOf("=");
        return [c.slice(0, idx).trim(), c.slice(idx + 1).trim()];
      }).filter(([, v]) => v !== undefined)
    );
    const user = await getSessionUser(cookies["chms_session"]);

    // partner (vendor) principal — only resolved for partner/* routes
    const isPartnerRoute = segments[0] === "partner";
    const partner = isPartnerRoute
      ? await getPartnerSessionUser(cookies["chms_partner_session"])
      : null;

    // kiosk principal (device token) for /kiosk/* routes
    let kiosk: Awaited<ReturnType<typeof getKioskContext>> = null;
    if (segments[0] === "kiosk") {
      kiosk = await getKioskContext(url.searchParams.get("token") ?? "");
      if (!kiosk) throw unauthorized("Kiosk session invalid or expired.");
    }

    const def = matched.def;
    if (def.pattern.startsWith("partner/")) {
      // partner console: guarded by the partner session, never by church roles
      if (!def.isPublic && !partner) throw unauthorized("Partner sign-in required.");
      if (def.partnerPermission && !partnerCan(partner, def.partnerPermission)) {
        throw forbidden(`Your partner role does not permit this action.`);
      }
    } else {
      if (!def.isPublic && !user) throw unauthorized();
      if (def.permission && !can(user, def.permission)) {
        throw forbidden(`Requires "${def.permission}" permission.`);
      }
      if (user) assertModuleCeiling(user, segments, def.permission);
    }

    let body: JsonRecord | undefined = undefined;
    if (method !== "GET" && method !== "DELETE") {
      try {
        const text = await req.text();
        // Only plain objects are valid request bodies — a top-level string,
        // number or null is treated as an empty body (no handler consumes
        // arrays/primitives at the root, and the type contract forbids it).
        const parsed: unknown = text ? JSON.parse(text) : {};
        body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as JsonRecord)
          : {};
      } catch {
        throw new ApiError(400, "bad_request", "Invalid JSON body.");
      }
    }

    // Client IP (10): take the LAST x-forwarded-for hop — the one OUR own
    // proxy appended. The first hop is client-controlled (spoofable) and
    // intermediate hops are proxies we do not administer.
    const forwarded = req.headers.get("x-forwarded-for");
    const clientIp = forwarded ? (forwarded.split(",").pop() ?? "").trim() || null : null;
    const ctx: ApiContext = {
      req,
      user,
      partner,
      kiosk,
      params: matched.params,
      query: url.searchParams,
      body,
      ip: clientIp,
      userAgent: req.headers.get("user-agent"),
      requestId,
    };

    const result = await def.handler(ctx);
    if (result instanceof Response) return result;
    return jsonOk(result ?? { ok: true });
  } catch (err) {
    if (err instanceof ApiError) {
      return jsonOk({ error: err.code, message: err.message, details: err.details }, { status: err.status });
    }
    console.error("[api] unhandled error:", { requestId, err });
    return jsonOk({ error: "internal", message: "Something went wrong on the server.", details: { requestId } }, { status: 500 });
  }
}

/**
 * Route registration — promise-memoized (RACE-SAFE).
 *
 * Bug this replaces: a boolean `registered` flag was set BEFORE the 27 dynamic
 * imports resolved. Concurrent cold-start dispatches saw the flag already true,
 * skipped registration, and matched against an EMPTY route table → intermittent
 * `404 Unknown API path.` for perfectly registered routes (reproduced on a cold
 * dev server: the first concurrent POST /partner/auth/login 404'd while a
 * simultaneous GET /auth/me resolved). Memoizing the PROMISE (not the flag)
 * guarantees every dispatch awaits the same completion — no dispatch can ever
 * match a half-registered table. On failure the promise is cleared so the next
 * request retries registration instead of caching a permanently broken router.
 */
let registrationPromise: Promise<void> | null = null;

function registerModules(): Promise<void> {
  if (!registrationPromise) {
    registrationPromise = (async () => {
      // Import each module's route definitions (backend layer).
      const { registerAuthRoutes } = await import("@/server/api/routes/auth");
      const { registerProfileRoutes } = await import("@/server/api/routes/profile");
      const { registerPeopleRoutes } = await import("@/server/api/routes/people");
      const { registerGroupRoutes } = await import("@/server/api/routes/groups");
      const { registerCheckinRoutes } = await import("@/server/api/routes/checkin");
      // Events & Registration registers BEFORE events.ts so its literal
      // prefixes (events/me/*, events/check-in, events/registration/*) are not
      // captured by events.ts's parameterized "events/:id" patterns.
      const { registerEventRegistrationRoutes } = await import("@/server/api/routes/event-registration");
      const { registerEventRoutes } = await import("@/server/api/routes/events");
      const { registerCalendarRoutes, registerUnifiedCalendarRoutes } = await import("@/server/api/routes/calendar");
      const { registerWorkflowBuilderRoutes } = await import("@/server/api/routes/workflow-builder");
      const { registerApiPlatformRoutes } = await import("@/server/api/routes/api-platform");
      const { registerAssetRoutes } = await import("@/server/api/routes/assets");
      const { registerGivingRoutes } = await import("@/server/api/routes/giving");
      const { registerAccountingRoutes } = await import("@/server/api/routes/accounting");
      const { registerCommsRoutes } = await import("@/server/api/routes/comms");
      const { registerChatRoutes } = await import("@/server/api/routes/chat");
      const { registerVolunteerRoutes } = await import("@/server/api/routes/volunteers");
      const { registerCareRoutes } = await import("@/server/api/routes/care");
      const { registerWorkflowRoutes } = await import("@/server/api/routes/workflows");
      const { registerReportRoutes } = await import("@/server/api/routes/reports");
      const { registerAdminRoutes } = await import("@/server/api/routes/admin");
      const { registerAccessRoutes } = await import("@/server/api/routes/access");
      const { registerPortalRoutes } = await import("@/server/api/routes/portal");
      const { registerPartnerRoutes } = await import("@/server/api/routes/partner");
      const { registerNotificationRoutes } = await import("@/server/api/routes/notifications");
      const { registerPushRoutes } = await import("@/server/api/routes/push");
      const { registerAiRoutes } = await import("@/server/api/routes/ai");
      const { registerTenantRoutes } = await import("@/server/api/routes/tenant");
      const { registerWhatsAppRoutes } = await import("@/server/api/routes/whatsapp");
      const { registerPipelineRoutes } = await import("@/server/api/routes/pipeline");
      const { registerAiBeyondRoutes } = await import("@/server/api/routes/aibeyond");
      const { registerPublicFormRoutes } = await import("@/server/api/routes/public-forms");
      const { registerDocumentRoutes } = await import("@/server/api/routes/documents");
      const { registerCelebrationRoutes } = await import("@/server/api/routes/celebration");
      const { registerMeetingRoutes } = await import("@/server/api/routes/meetings");
      const { registerSearchRoutes } = await import("@/server/api/routes/search");
      const { registerPublicGivingRoutes } = await import("@/server/api/routes/public-giving");
      const { registerPublicEventRoutes } = await import("@/server/api/routes/public-events");
      const { registerCampaignRoutes } = await import("@/server/api/routes/campaigns");
      registerAuthRoutes();
      registerProfileRoutes();
      registerPeopleRoutes();
      registerGroupRoutes();
      registerCheckinRoutes();
      registerEventRegistrationRoutes();
      registerEventRoutes();
      registerCalendarRoutes();
      registerMeetingRoutes();
      registerAssetRoutes();
      registerGivingRoutes();
      registerAccountingRoutes();
      registerCommsRoutes();
      registerChatRoutes();
      registerVolunteerRoutes();
      registerCareRoutes();
      registerWorkflowRoutes();
      registerReportRoutes();
      registerAdminRoutes();
      registerAccessRoutes();
      registerPortalRoutes();
      registerPartnerRoutes();
      registerNotificationRoutes();
      registerPushRoutes();
      registerAiRoutes();
      registerTenantRoutes();
      registerWhatsAppRoutes();
      registerSearchRoutes();
      registerPublicGivingRoutes();
      registerPublicEventRoutes();
      registerCampaignRoutes();
      registerUnifiedCalendarRoutes();
      registerWorkflowBuilderRoutes();
      registerApiPlatformRoutes();
      registerPipelineRoutes();
      registerAiBeyondRoutes();
      registerPublicFormRoutes();
      registerDocumentRoutes();
      registerCelebrationRoutes();
    })().catch((err) => {
      // Never cache a failed registration — the next request retries it.
      registrationPromise = null;
      throw err;
    });
  }
  return registrationPromise;
}
