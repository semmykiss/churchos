import { runDueWorkflows } from "@/server/services/workflow-builder";

/**
 * Cron seam for the workflow builder: call this URL from Vercel Cron, a
 * hosted scheduler or any cron job once an hour. The bearer secret is set in
 * CRON_SECRET — without it the endpoint is disabled (fail closed).
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await runDueWorkflows();
  return Response.json({ ok: true, ...result });
}
