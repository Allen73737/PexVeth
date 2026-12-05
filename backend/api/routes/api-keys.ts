import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateApiKeyRequestSchema, UpdateApiKeyRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { ApiKeyService } from "../../services/api-key-management/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Key management and usage for the signed-in user (session auth, not API-key auth). */
export function registerApiKeyRoutes(app: FastifyInstance, deps: { auth: AuthService; keys: ApiKeyService }): void {
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.apiKeys, guard, async (request) => ({ apiKeys: await deps.keys.list(authContext(request).userId) }));

  app.post(API_PATHS.apiKeys, guard, async (request, reply) => {
    const body = parseBody(CreateApiKeyRequestSchema, request.body);
    const created = await deps.keys.create(authContext(request).userId, body);
    // The only response that ever contains the key. Never cache it.
    reply.header("cache-control", "no-store");
    return reply.status(201).send(created);
  });

  app.patch<{ Params: { keyId: string } }>(API_PATHS.apiKey, guard, async (request) => {
    const body = parseBody(UpdateApiKeyRequestSchema, request.body);
    return { apiKey: await deps.keys.update(authContext(request).userId, request.params.keyId, body) };
  });

  app.delete<{ Params: { keyId: string } }>(API_PATHS.apiKey, guard, async (request, reply) => {
    await deps.keys.revoke(authContext(request).userId, request.params.keyId);
    return reply.status(204).send();
  });

  app.get(API_PATHS.usage, guard, async (request) => {
    const raw = Number((request.query as { days?: string }).days ?? 7);
    const days = Number.isInteger(raw) && raw >= 1 && raw <= 90 ? raw : 7;
    return deps.keys.usage(authContext(request).userId, days);
  });
}
