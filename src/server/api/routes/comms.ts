import { route } from "@/server/api/router";
import * as comms from "@/server/services/comms";
import * as credits from "@/server/services/sms-credits";
import { badRequest } from "@/server/http";
import { optInt, optStr } from "@/server/api/body";

/**
 * Communications routes (thin controllers — all logic in services).
 */
export function registerCommsRoutes() {
  route({
    method: "GET", pattern: "messages", permission: "comms.view",
    handler: async (ctx) => comms.listMessages(ctx.user!),
  });

  route({
    method: "POST", pattern: "messages", permission: "comms.view", // channel permission enforced per-body in the service
    handler: async (ctx) => comms.createMessage(ctx.user!, ctx.body, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "GET", pattern: "messages/:id", permission: "comms.view",
    handler: async (ctx) => comms.getMessage(ctx.user!, ctx.params.id),
  });

  route({
    method: "POST", pattern: "messages/:id/send", permission: "comms.view", // channel permission enforced per-message in the service
    handler: async (ctx) => comms.sendMessage(ctx.user!, ctx.params.id, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "POST", pattern: "messages/:id/cancel", permission: "comms.view", // channel permission enforced per-message in the service
    handler: async (ctx) => comms.cancelMessage(ctx.user!, ctx.params.id, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  route({
    method: "GET", pattern: "segments/preview", permission: "comms.view",
    handler: async (ctx) =>
      comms.previewSegment(ctx.user!, {
        stage: ctx.query.get("stage") ?? undefined,
        groupIds: ctx.query.get("groupIds") ?? undefined,
        tagIds: ctx.query.get("tagIds") ?? undefined,
        consentCategory: ctx.query.get("consentCategory") ?? undefined,
        channel: ctx.query.get("channel") ?? undefined,
      }),
  });

  // Audience preview for an EXPLICIT selection (People CRM bulk bar) — POST
  // because an id list does not fit a query string. Channel send permission is
  // NOT needed to preview (counts only); sending stays strictly gated.
  route({
    method: "POST", pattern: "comms/selection-preview", permission: "comms.view",
    handler: async (ctx) => comms.previewSelection(ctx.user!, ctx.body ?? {}),
  });

  route({
    method: "GET", pattern: "consent", permission: "consent.view",
    handler: async (ctx) => comms.listConsent(ctx.user!, ctx.query.get("search") ?? undefined),
  });

  route({
    method: "POST", pattern: "consent", permission: "consent.view",
    handler: async (ctx) => comms.updateConsent(ctx.user!, ctx.body, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });

  // ── SMS credits (append-only ledger) ─────────────────────────────────────
  route({
    method: "GET", pattern: "comms/credits", permission: "comms.view",
    handler: async (ctx) => credits.creditsOverview(ctx.user!),
  });

  // Top-up / adjustment — gated like sending SMS, audited inside the service.
  route({
    method: "POST", pattern: "comms/credits/grant", permission: "comms.view", // permission enforced in the service
    handler: async (ctx) => {
      credits.assertCanManageCredits(ctx.user!);
      return credits.grantCredits(
        ctx.user!,
        { amount: optInt(ctx.body?.amount), reason: optStr(ctx.body?.reason), note: optStr(ctx.body?.note) },
        { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined },
      );
    },
  });
}
