import { runCelebrationsAutomation } from "@/server/services/celebration-greetings";
import { safeEqual } from "@/server/http";

/**
 * Cron seam for automatic celebration greetings. Call hourly (or daily) from
 * Vercel Cron / any scheduler with `Authorization: Bearer CRON_SECRET`.
 *
 * Each org's configured send time and "already ran today" guard are enforced
 * inside the service, so it is safe to call this more than once a day.
 * Without CRON_SECRET the endpoint is disabled (fail closed).
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !safeEqual(req.headers.get("authorization"), `Bearer ${secret}`)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await runCelebrationsAutomation();
  return Response.json({ ok: true, ...result });
}
