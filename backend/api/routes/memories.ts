import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateUserMemoryRequestSchema, UpdateUserMemoryRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { MemoryService } from "../../services/memory/service";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { memoryId: string } };

/** Universal cross-model Memory Vault routes. */
export function registerMemoryRoutes(app: FastifyInstance, deps: { auth: AuthService; memories: MemoryService }): void {
  const { memories } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.memories, guard, async (request) => ({
    memories: await memories.list(authContext(request).userId),
  }));

  app.post(API_PATHS.memories, guard, async (request, reply) => {
    const body = parseBody(CreateUserMemoryRequestSchema, request.body);
    return reply.status(201).send({ memory: await memories.create(authContext(request).userId, body) });
  });

  app.patch<IdParams>(API_PATHS.memory, guard, async (request) => {
    const body = parseBody(UpdateUserMemoryRequestSchema, request.body);
    return { memory: await memories.update(authContext(request).userId, request.params.memoryId, body) };
  });

  app.delete<IdParams>(API_PATHS.memory, guard, async (request, reply) => {
    await memories.remove(authContext(request).userId, request.params.memoryId);
    return reply.status(204).send();
  });
}
