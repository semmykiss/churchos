import { route } from "@/server/api/router";
import * as chat from "@/server/services/chat";
import { optArr, optBool, optStr } from "@/server/api/body";

/**
 * Chat routes (thin controllers — all logic in services).
 * Real-time delivery runs on the socket.io service; these REST endpoints own
 * persistence + permissions. "comms.chat.use" gates the whole surface; deeper
 * access (participant / church-wide) is enforced in the service.
 */
export function registerChatRoutes() {
  route({
    method: "GET", pattern: "chat/conversations", permission: "comms.chat.use",
    handler: async (ctx) => chat.listConversations(ctx.user!),
  });

  route({
    method: "POST", pattern: "chat/conversations/direct", permission: "comms.chat.use",
    handler: async (ctx) => chat.createDirect(ctx.user!, { personId: optStr(ctx.body?.personId) }),
  });

  route({
    method: "POST", pattern: "chat/conversations/group", permission: "comms.chat.use",
    handler: async (ctx) => chat.createGroup(ctx.user!, { groupId: optStr(ctx.body?.groupId), title: optStr(ctx.body?.title) }),
  });

  route({
    method: "GET", pattern: "chat/conversations/:id/messages", permission: "comms.chat.use",
    handler: async (ctx) =>
      chat.listMessages(ctx.user!, ctx.params.id, {
        before: ctx.query.get("before") ?? undefined,
        after: ctx.query.get("after") ?? undefined,
        limit: ctx.query.get("limit") ?? undefined,
      }),
  });

  // Live thread over SSE when the socket.io service is unavailable (Vercel).
  route({
    method: "GET", pattern: "chat/conversations/:id/stream", permission: "comms.chat.use",
    handler: async (ctx) =>
      chat.streamConversation(ctx.user!, ctx.params.id, ctx.query.get("after") ?? undefined, ctx.req.signal),
  });

  // Typing presence heartbeat (works on serverless; mirrored on the socket).
  route({
    method: "POST", pattern: "chat/conversations/:id/typing", permission: "comms.chat.use",
    handler: async (ctx) => chat.setTyping(ctx.user!, ctx.params.id, optBool(ctx.body?.typing) === true),
  });

  route({
    method: "GET", pattern: "chat/conversations/:id/typing", permission: "comms.chat.use",
    handler: async (ctx) => chat.listTyping(ctx.user!, ctx.params.id),
  });

  route({
    method: "POST", pattern: "chat/conversations/:id/messages", permission: "comms.chat.use",
    handler: async (ctx) => chat.sendMessage(ctx.user!, ctx.params.id, { body: optStr(ctx.body?.body), replyToId: optStr(ctx.body?.replyToId) }),
  });

  route({
    method: "POST", pattern: "chat/conversations/:id/read", permission: "comms.chat.use",
    handler: async (ctx) => chat.markRead(ctx.user!, ctx.params.id),
  });

  route({
    method: "DELETE", pattern: "chat/messages/:id", permission: "comms.chat.use",
    handler: async (ctx) => chat.deleteMessage(ctx.user!, ctx.params.id),
  });

  route({
    method: "GET", pattern: "chat/directory/people", permission: "comms.chat.use",
    handler: async (ctx) => chat.directory(ctx.user!, ctx.query.get("search") ?? undefined),
  });

  route({
    method: "GET", pattern: "chat/directory/groups", permission: "comms.chat.use",
    handler: async (ctx) => chat.myGroups(ctx.user!),
  });

  // ── socket-service support (any authenticated session; used by the chat
  //    websocket service to validate handshakes and room joins) ──
  route({
    method: "GET", pattern: "chat/whoami", permission: "",
    handler: async (ctx) => chat.whoami(ctx.user!),
  });

  route({
    method: "POST", pattern: "chat/access-check", permission: "",
    handler: async (ctx) => chat.accessCheck(ctx.user!, { ids: optArr(ctx.body?.ids) }),
  });

  route({
    method: "POST", pattern: "chat/socket-ticket", permission: "",
    handler: async (ctx) => ({ ticket: ctx.user!.sessionId }),
  });
}
