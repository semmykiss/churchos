import { route } from "@/server/api/router";
import * as campaigns from "@/server/services/campaigns";
import type { Segment } from "@/server/services/comms";

/** Church names are admin-controlled but still must not inject into HTML. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => (
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>)[c] ?? c
  ));
}

function segmentOf(raw: unknown): Segment {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const arr = (k: string) => (Array.isArray(s[k]) ? (s[k] as unknown[]).map(String) : undefined);
  return {
    stage: arr("stage"),
    groupIds: arr("groupIds"),
    tagIds: arr("tagIds"),
    personIds: arr("personIds"),
    consentCategory: typeof s.consentCategory === "string" ? s.consentCategory : undefined,
  };
}

/** Campaign management (authenticated) + public tracking pixel/link/opt-out. */
export function registerCampaignRoutes() {
  route({
    method: "GET", pattern: "campaigns/templates", permission: "comms.view",
    handler: async (ctx) => campaigns.listTemplates(ctx.user!),
  });
  route({
    method: "POST", pattern: "campaigns/templates", permission: "comms.view",
    handler: async (ctx) => campaigns.createTemplate(ctx.user!, {
      name: String(ctx.body?.name ?? ""),
      subject: String(ctx.body?.subject ?? ""),
      bodyText: String(ctx.body?.bodyText ?? ""),
      category: typeof ctx.body?.category === "string" ? ctx.body.category : undefined,
    }),
  });
  route({
    method: "DELETE", pattern: "campaigns/templates/:id", permission: "comms.view",
    handler: async (ctx) => campaigns.deleteTemplate(ctx.user!, ctx.params.id),
  });
  route({
    method: "POST", pattern: "campaigns/preview", permission: "comms.view",
    handler: async (ctx) => campaigns.previewCampaign(ctx.user!, {
      templateId: String(ctx.body?.templateId ?? ""),
      subject: String(ctx.body?.subject ?? ""),
      bodyText: String(ctx.body?.bodyText ?? ""),
      personId: typeof ctx.body?.personId === "string" ? ctx.body.personId : undefined,
    }),
  });
  route({
    method: "POST", pattern: "campaigns/send", permission: "comms.view",
    handler: async (ctx) => campaigns.sendCampaign(ctx.user!, {
      templateId: String(ctx.body?.templateId ?? ""),
      channel: typeof ctx.body?.channel === "string" ? ctx.body.channel : "email",
      segment: segmentOf(ctx.body?.segment),
      origin: new URL(ctx.req.url).origin,
    }, { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined }),
  });
  route({
    method: "GET", pattern: "campaigns/stats", permission: "comms.view",
    handler: async (ctx) => campaigns.campaignStats(ctx.user!),
  });

  // ── public tracking endpoints (HMAC-signed, org-scoped tokens) ──────────────
  route({
    method: "GET", pattern: "t/:token", isPublic: true,
    handler: async (ctx) => {
      const { url } = await campaigns.recordClick(ctx.params.token);
      return Response.redirect(url, 302);
    },
  });
  route({
    method: "GET", pattern: "o/:token", isPublic: true,
    handler: async (ctx) => {
      await campaigns.recordOpen(ctx.params.token);
      // Transparent 1x1 GIF — the pixel never depends on a static asset path.
      return new Response(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"), {
        headers: { "content-type": "image/gif", "cache-control": "no-store, no-cache, must-revalidate" },
      });
    },
  });
  route({
    method: "GET", pattern: "u/:token", isPublic: true,
    handler: async (ctx) => {
      const { churchName, channel } = await campaigns.applyUnsubscribe(ctx.params.token);
      const safeName = escapeHtml(churchName);
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribed — ChurchOS</title></head>
<body style="margin:0;background:#f4f5f9;font-family:Inter,system-ui,sans-serif;color:#14161c;display:grid;place-items:center;min-height:100vh">
  <div style="max-width:440px;margin:24px;padding:32px;background:#fff;border:1px solid #e4e7f0;border-radius:18px;box-shadow:0 1px 2px rgba(20,22,28,.05)">
    <p style="margin:0;font-size:11px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#646a7a">${safeName}</p>
    <h1 style="margin:14px 0 8px;font-size:24px;letter-spacing:-.02em">You&rsquo;re unsubscribed</h1>
    <p style="margin:0;color:#4b5162;line-height:1.6;font-size:14px">You will no longer receive ${channel === "sms" ? "SMS" : "email"} messages in this category from ${safeName}. You can change this any time in your church profile.</p>
  </div>
</body></html>`;
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    },
  });
}
