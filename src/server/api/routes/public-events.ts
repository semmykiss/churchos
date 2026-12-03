import { route } from "@/server/api/router";
import {
  publicEventInfo,
  publicRegister,
  publicTicketByToken,
  type PublicRegistrationInput,
} from "@/server/services/event-registration";

/**
 * Public event RSVP — /e/<eventId>. No session: the event row resolves the
 * org server-side; nothing about other attendees is exposed.
 */
export function registerPublicEventRoutes() {
  route({
    method: "GET",
    pattern: "public/events/:id",
    isPublic: true,
    handler: async (ctx) => publicEventInfo(ctx.params.id),
  });

  route({
    method: "POST",
    pattern: "public/events/:id/register",
    isPublic: true,
    handler: async (ctx) => {
      const input: PublicRegistrationInput = {};
      if (ctx.body && typeof ctx.body === "object") {
        for (const [k, v] of Object.entries(ctx.body as Record<string, unknown>)) {
          if (typeof v === "string") (input as Record<string, string>)[k] = v;
        }
        if (typeof ctx.body.quantity === "number") input.quantity = ctx.body.quantity;
      }
      return publicRegister(ctx.params.id, input, {
        ip: ctx.ip ?? undefined,
        userAgent: ctx.userAgent ?? undefined,
      });
    },
  });

  route({
    method: "GET",
    pattern: "public/tickets/:token",
    isPublic: true,
    handler: async (ctx) => publicTicketByToken(ctx.params.token),
  });
}
