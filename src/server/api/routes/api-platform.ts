import { route } from "@/server/api/router";
import * as platform from "@/server/services/api-platform";

/** Staff-facing developer settings (admin.manage). The public API adapter is
 *  a separate Next route authenticated by API key, not a session. */
export function registerApiPlatformRoutes() {
  route({
    method: "GET", pattern: "developer/keys", permission: "admin.manage",
    handler: async (ctx) => platform.listKeys(ctx.user!),
  });
  route({
    method: "POST", pattern: "developer/keys", permission: "admin.manage",
    handler: async (ctx) => platform.createKey(ctx.user!, ctx.body ?? {}),
  });
  route({
    method: "DELETE", pattern: "developer/keys/:id", permission: "admin.manage",
    handler: async (ctx) => platform.revokeKey(ctx.user!, ctx.params.id),
  });
  route({
    method: "GET", pattern: "developer/webhooks", permission: "admin.manage",
    handler: async (ctx) => platform.listWebhooks(ctx.user!),
  });
  route({
    method: "POST", pattern: "developer/webhooks", permission: "admin.manage",
    handler: async (ctx) => platform.createWebhook(ctx.user!, ctx.body ?? {}),
  });
  route({
    method: "POST", pattern: "developer/webhooks/:id/toggle", permission: "admin.manage",
    handler: async (ctx) => platform.toggleWebhook(ctx.user!, ctx.params.id, ctx.body?.enabled === true),
  });
  route({
    method: "DELETE", pattern: "developer/webhooks/:id", permission: "admin.manage",
    handler: async (ctx) => platform.deleteWebhook(ctx.user!, ctx.params.id),
  });
}
