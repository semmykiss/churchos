import { route } from "@/server/api/router";
import { badRequest } from "@/server/http";
import { can } from "@/server/permissions";
import * as celebration from "@/server/services/celebration";

/**
 * Celebration routes (thin controllers — logic in the service).
 *
 * Permission: celebrations.view on every route (module-matrix gated).
 * SECURITY: `includePrivate` (see people who opted OUT of the directory) is
 * resolved from the VIEWER'S PERMISSIONS (people.edit holders), never from
 * the query string — the previous implementation let any member bypass
 * directory privacy by appending ?includePrivate=true.
 */
export function registerCelebrationRoutes() {
  const staffBypass = (user: NonNullable<Parameters<typeof can>[0]>, requested: boolean) =>
    requested && can(user, "people.edit");

  route({
    method: "GET",
    pattern: "celebrations",
    permission: "celebrations.view",
    handler: async (ctx) => {
      const num = (k: string, fallback: number) => {
        const v = Number(ctx.query.get(k));
        return Number.isFinite(v) && v > 0 ? v : fallback;
      };
      const range = (ctx.query.get("range") ?? undefined) as celebration.CelebrationRange | undefined;
      if (range && !["today", "week", "month", "quarter", "year", "all"].includes(range)) {
        throw badRequest("Invalid range.");
      }
      const type = (ctx.query.get("type") ?? undefined) as celebration.CelebrationType | undefined;
      if (type && !["all", "birthday", "anniversary"].includes(type)) throw badRequest("Invalid type.");
      const sortBy = (ctx.query.get("sortBy") ?? undefined) as "date" | "name" | "age" | undefined;
      if (sortBy && !["date", "name", "age"].includes(sortBy)) throw badRequest("Invalid sortBy.");
      const sortOrder = ctx.query.get("sortOrder") === "desc" ? "desc" : ctx.query.get("sortOrder") === "asc" ? "asc" : undefined;

      return celebration.listCelebrations(ctx.user!, {
        range,
        type,
        campusId: ctx.query.get("campusId") || undefined,
        search: ctx.query.get("search") || undefined,
        includePrivate: staffBypass(ctx.user!, ctx.query.get("includePrivate") === "true"),
        sortBy,
        sortOrder,
      });
    },
  });

  route({
    method: "GET",
    pattern: "celebrations/upcoming",
    permission: "celebrations.view",
    handler: async (ctx) => {
      const days = Number(ctx.query.get("days") ?? 30);
      return celebration.getUpcomingCelebrations(
        ctx.user!,
        Number.isFinite(days) && days >= 1 && days <= 366 ? days : 30,
        staffBypass(ctx.user!, ctx.query.get("includePrivate") === "true"),
      );
    },
  });

  route({
    method: "GET",
    pattern: "celebrations/export",
    permission: "celebrations.view",
    handler: async (ctx) => {
      const range = (ctx.query.get("range") ?? "year") as celebration.CelebrationRange;
      return celebration.exportCelebrations(
        ctx.user!,
        range,
        staffBypass(ctx.user!, ctx.query.get("includePrivate") === "true"),
      );
    },
  });
}
