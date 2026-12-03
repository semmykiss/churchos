import { route } from "@/server/api/router";
import * as search from "@/server/services/search";

/**
 * Universal search (⌘K). The route gate is "any authenticated user" — the
 * service re-checks per-entity permissions, so results only ever contain
 * record types the caller may see in the nav.
 */
export function registerSearchRoutes() {
  route({
    method: "GET",
    pattern: "search",
    permission: "",
    handler: async (ctx) => {
      const q = ctx.query.get("q") ?? "";
      const hits = await search.globalSearch(ctx.user!, q);
      return { query: q, hits };
    },
  });
}
