import { authenticateKey, publicQuery } from "@/server/services/api-platform";

/**
 * Public REST API — bearer API keys instead of a browser session.
 * Read-only v1: /people, /groups, /events, /documents, /giving/donations.
 * Each key carries explicit scopes; responses are tenant-scoped to the key's
 * org and never include a session or another tenant's data.
 */
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ path: string[] }> },
) {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const auth = await authenticateKey(token);
  if (!auth) {
    return Response.json({ error: "invalid_api_key" }, { status: 401 });
  }
  const { path } = await ctx.params;
  const result = await publicQuery(auth.orgId, auth.scopes, path ?? [], new URL(req.url).searchParams);
  if (result.error) {
    return Response.json({ error: result.error }, { status: result.status ?? 400 });
  }
  return Response.json(result.data, { headers: { "cache-control": "no-store" } });
}
