import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateModelAliasRequestSchema, UpdateModelAliasRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { ModelAliasService } from "../../services/api-key-management/aliases";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { aliasId: string } };

export function registerModelAliasRoutes(app: FastifyInstance, deps: { auth: AuthService; aliases: ModelAliasService }): void {
  const { aliases } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.modelAliases, guard, async (request) => ({ aliases: await aliases.list(authContext(request).userId) }));

  app.post(API_PATHS.modelAliases, guard, async (request, reply) => {
    const body = parseBody(CreateModelAliasRequestSchema, request.body ?? {});
    return reply.status(201).send({ alias: await aliases.create(authContext(request).userId, body) });
  });

  app.patch<IdParams>(API_PATHS.modelAlias, guard, async (request) => {
    const body = parseBody(UpdateModelAliasRequestSchema, request.body);
    return { alias: await aliases.update(authContext(request).userId, request.params.aliasId, body) };
  });

  app.delete<IdParams>(API_PATHS.modelAlias, guard, async (request, reply) => {
    await aliases.remove(authContext(request).userId, request.params.aliasId);
    return reply.status(204).send();
  });
}
