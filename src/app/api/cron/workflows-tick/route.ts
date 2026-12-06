import { runDueWorkflows } from "@/server/services/workflow-builder";
import { processWebhookRetries } from "@/server/services/api-platform";
import { safeEqual } from "@/server/http";

/**
 * Cron seam for the workflow builder: call this URL from Vercel Cron, a
 * hosted scheduler or any cron job once an hour. The bearer secret is set in
 * CRON_SECRET — without it the endpoint is disabled (fail closed).
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !safeEqual(req.headers.get("authorization"), `Bearer ${secret}`)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const [workflows, webhooks] = await Promise.all([
    runDueWorkflows(),
    processWebhookRetries(),
  ]);
  return Response.json({ ok: true, ...workflows, webhookRetries: webhooks });
}
