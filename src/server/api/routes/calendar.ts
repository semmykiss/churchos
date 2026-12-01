import { route } from "@/server/api/router";
import * as calendar from "@/server/services/calendar";

/**
 * Calendar subscription routes (thin controllers — all logic in services).
 * The .ics feed is PUBLIC: calendar clients (Google/Apple/Outlook) cannot log
 * in, so the org feed token in the URL is the credential (kiosk-token pattern).
 */
export function registerCalendarRoutes() {
  // Subscribable org feed — GET /api/v1/calendar/feed.ics?token=<feedToken>
  route({
    method: "GET", pattern: "calendar/feed.ics", isPublic: true,
    handler: async (ctx) => {
      const { ics, filename } = await calendar.buildOrgFeedByToken(ctx.query.get("token") ?? "");
      return new Response(ics, {
        status: 200,
        headers: {
          "content-type": "text/calendar; charset=utf-8",
          "content-disposition": `inline; filename="${filename}"`,
          "cache-control": "no-store",
        },
      });
    },
  });

  // Single-event "Add to calendar" download for logged-in users.
  // The .ics suffix is part of the :id segment (`<id>.ics`) — strip it here.
  route({
    method: "GET", pattern: "calendar/event/:id", permission: "events.view",
    handler: async (ctx) => {
      const eventId = ctx.params.id.replace(/\.ics$/, "");
      const { ics, filename } = await calendar.buildEventIcs(ctx.user!, eventId);
      return new Response(ics, {
        status: 200,
        headers: {
          "content-type": "text/calendar; charset=utf-8",
          "content-disposition": `attachment; filename="${filename}"`,
          "cache-control": "no-store",
        },
      });
    },
  });

  // Admin: subscribe URL + current event count for the dialog.
  route({
    method: "GET", pattern: "calendar/feed-info", permission: "events.view",
    handler: async (ctx) => calendar.getCalendarFeedInfo(ctx.user!),
  });

  // Admin: revoke the old URL and mint a new token (e.g. after a leak).
  route({
    method: "POST", pattern: "calendar/feed/regenerate", permission: "events.manage",
    handler: async (ctx) => calendar.regenerateCalendarFeedToken(ctx.user!),
  });
}
