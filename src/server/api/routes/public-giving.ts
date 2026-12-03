import { route } from "@/server/api/router";
import {
  publicGivingInfo,
  publicGivingLink,
  submitPublicGift,
  type PublicGiftInput,
} from "@/server/services/public-giving";

/**
 * Public hosted giving — /g/<slug>. No session: the unique org slug is the
 * sole tenant key, and all validation/auditing lives in the service.
 */
export function registerPublicGivingRoutes() {
  // Authenticated staff helper (not public) — copy the church's giving URL.
  route({
    method: "GET",
    pattern: "giving/public-link",
    permission: "giving.view.all",
    handler: async (ctx) => publicGivingLink(ctx.user!),
  });

  route({
    method: "GET",
    pattern: "public/give/:slug",
    isPublic: true,
    handler: async (ctx) => publicGivingInfo(ctx.params.slug),
  });

  route({
    method: "POST",
    pattern: "public/give/:slug",
    isPublic: true,
    handler: async (ctx) => {
      const input: PublicGiftInput = {};
      if (ctx.body && typeof ctx.body === "object") {
        for (const [k, v] of Object.entries(ctx.body as Record<string, unknown>)) {
          if (typeof v === "string") (input as Record<string, string>)[k] = v;
        }
      }
      return submitPublicGift(ctx.params.slug, input, {
        ip: ctx.ip ?? undefined,
        userAgent: ctx.userAgent ?? undefined,
      });
    },
  });
}
