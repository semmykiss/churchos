import { route } from "@/server/api/router";
import * as push from "@/server/services/push";
import { optObj, optStr } from "@/server/api/body";

/**
 * Web Push routes (thin controllers). All require a normal session — the
 * browser subscribes itself while logged in; there is no cross-user push API.
 */
export function registerPushRoutes() {
  // The browser needs the server's VAPID public key to subscribe.
  route({
    method: "GET", pattern: "push/public-key", permission: "",
    handler: async () => push.getPushPublicKey(),
  });

  route({
    method: "POST", pattern: "push/subscriptions", permission: "",
    handler: async (ctx) => {
      // accepts the standard PushSubscriptionJSON shape {endpoint, keys:{p256dh,auth}}
      const keys = optObj(ctx.body?.keys);
      return push.saveSubscription(ctx.user!, {
        endpoint: optStr(ctx.body?.endpoint) ?? "",
        p256dh: optStr(keys?.p256dh) ?? optStr(ctx.body?.p256dh) ?? "",
        auth: optStr(keys?.auth) ?? optStr(ctx.body?.auth) ?? "",
        userAgent: ctx.userAgent,
      });
    },
  });

  route({
    method: "DELETE", pattern: "push/subscriptions", permission: "",
    handler: async (ctx) => push.deleteSubscription(ctx.user!, ctx.query.get("endpoint") ?? ""),
  });

  // Self-test — proves the whole chain (key → subscription → worker → banner).
  route({
    method: "POST", pattern: "push/test", permission: "",
    handler: async (ctx) => push.sendTestPush(ctx.user!),
  });
}
