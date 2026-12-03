import { route } from "@/server/api/router";
import * as builder from "@/server/services/workflow-builder";

/** Builder CRUD, dry-run, manual run and a tenant-scoped scheduler tick. */
export function registerWorkflowBuilderRoutes() {
  route({
    method: "GET", pattern: "workflows/defs", permission: "workflows.view",
    handler: async (ctx) => builder.listDefinitions(ctx.user!),
  });
  route({
    method: "POST", pattern: "workflows/defs", permission: "workflows.manage",
    handler: async (ctx) => builder.saveDefinition(ctx.user!, ctx.body),
  });
  route({
    method: "PUT", pattern: "workflows/defs/:id", permission: "workflows.manage",
    handler: async (ctx) => builder.saveDefinition(ctx.user!, { ...ctx.body, id: ctx.params.id }),
  });
  route({
    method: "DELETE", pattern: "workflows/defs/:id", permission: "workflows.manage",
    handler: async (ctx) => builder.deleteDefinition(ctx.user!, ctx.params.id),
  });
  route({
    method: "POST", pattern: "workflows/defs/:id/toggle", permission: "workflows.manage",
    handler: async (ctx) => builder.toggleDefinition(ctx.user!, ctx.params.id, ctx.body?.isActive === true),
  });
  route({
    method: "POST", pattern: "workflows/defs/:id/rollback", permission: "workflows.manage",
    handler: async (ctx) => builder.rollbackDefinition(ctx.user!, ctx.params.id, Number(ctx.body?.version)),
  });
  route({
    method: "POST", pattern: "workflows/defs/:id/preview", permission: "workflows.view",
    handler: async (ctx) => builder.previewDefinition(
      ctx.user!, ctx.params.id, typeof ctx.body?.personId === "string" ? ctx.body.personId : undefined,
    ),
  });
  route({
    method: "POST", pattern: "workflows/defs/:id/run", permission: "workflows.manage",
    handler: async (ctx) => builder.runNow(ctx.user!, ctx.params.id),
  });
  route({
    method: "POST", pattern: "workflows/tick", permission: "workflows.manage",
    handler: async (ctx) => builder.runOrgTick(ctx.user!.orgId),
  });
}
