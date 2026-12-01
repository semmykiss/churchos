import { route, type ApiContext } from "@/server/api/router";
import * as checkin from "@/server/services/checkin";
import { badRequest, unauthorized } from "@/server/http";
import { optObj, optStr, optStrArr } from "@/server/api/body";

/**
 * Check-in routes: staff (checkin.*) + token-scoped kiosk device endpoints (PUBLIC).
 * Kiosk handlers use ctx.kiosk (CheckinSession + event) as the principal — never ctx.user.
 */
function requireKiosk(ctx: ApiContext) {
  if (!ctx.kiosk) throw unauthorized("Kiosk session invalid or expired.");
  return ctx.kiosk;
}

export function registerCheckinRoutes() {
  // ── staff ──────────────────────────────────────────────────────────────────
  route({
    method: "GET", pattern: "checkin/rooms", permission: "checkin.view",
    handler: async (ctx) => checkin.getRooms(ctx.user!),
  });

  route({
    method: "POST", pattern: "checkin/sessions", permission: "checkin.manage",
    handler: async (ctx) => {
      const eventId = optStr(ctx.body?.eventId);
      if (!eventId) throw badRequest("eventId is required.");
      return checkin.openCheckinSession(ctx.user!, eventId);
    },
  });

  route({
    method: "GET", pattern: "checkin/sessions", permission: "checkin.view",
    handler: async (ctx) => checkin.listSessions(ctx.user!),
  });

  route({
    method: "POST", pattern: "checkin/sessions/:id/close", permission: "checkin.manage",
    handler: async (ctx) => checkin.closeCheckinSession(ctx.user!, ctx.params.id),
  });

  route({
    method: "GET", pattern: "checkin/roster", permission: "checkin.view",
    handler: async (ctx) => {
      const eventId = ctx.query.get("eventId");
      if (!eventId) throw badRequest("eventId is required.");
      return checkin.staffRoster(ctx.user!, eventId);
    },
  });

  route({
    method: "POST", pattern: "checkin/checkout", permission: "checkin.view",
    handler: async (ctx) => {
      return checkin.staffOverrideCheckout(
        ctx.user!,
        optStr(ctx.body?.childId) ?? "",
        optStr(ctx.body?.eventId) ?? "",
        optStr(ctx.body?.reason),
      );
    },
  });

  // ── kiosk (PUBLIC + token-scoped device principal) ─────────────────────────
  route({
    method: "GET", pattern: "kiosk/families", isPublic: true,
    handler: async (ctx) => {
      const kiosk = requireKiosk(ctx);
      const q =
        ctx.query.get("q") ??
        ctx.query.get("query") ??
        ctx.query.get("search") ??
        ctx.query.get("name") ??
        ctx.query.get("phone") ??
        "";
      return checkin.kioskFamilies(kiosk, q);
    },
  });

  route({
    method: "POST", pattern: "kiosk/checkin", isPublic: true,
    handler: async (ctx) => {
      const kiosk = requireKiosk(ctx);
      // clientRefs: {childId: clientRef} — from the offline queue; replays return the original record
      return checkin.kioskCheckin(
        kiosk,
        optStrArr(ctx.body?.childIds) ?? [],
        optStr(ctx.body?.guardianPersonId),
        optObj(ctx.body?.clientRefs) as Record<string, string> | undefined,
      );
    },
  });

  route({
    method: "POST", pattern: "kiosk/checkout", isPublic: true,
    handler: async (ctx) => {
      const kiosk = requireKiosk(ctx);
      return checkin.kioskCheckout(
        kiosk,
        optStr(ctx.body?.childId) ?? "",
        optStr(ctx.body?.code),
        optStr(ctx.body?.guardianPersonId),
        optStr(ctx.body?.clientRef),
      );
    },
  });

  route({
    method: "GET", pattern: "kiosk/roster", isPublic: true,
    handler: async (ctx) => checkin.kioskRoster(requireKiosk(ctx)),
  });
}
