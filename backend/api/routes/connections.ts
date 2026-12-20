import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateConnectionRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { ConnectionService } from "../../services/connections/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Email accounts and calendars (D-026). Sign-ins go in and are never returned. */
export function registerConnectionRoutes(app: FastifyInstance, deps: { auth: AuthService; connections: ConnectionService }): void {
  const { connections } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.connections, guard, async (request) => ({ connections: await connections.list(authContext(request).userId), available: connections.available }));

  app.post(API_PATHS.connections, guard, async (request, reply) => {
    const body = parseBody(CreateConnectionRequestSchema, request.body);
    return reply.status(201).send({ connection: await connections.create(authContext(request).userId, body) });
  });

  app.delete<{ Params: { connectionId: string } }>(API_PATHS.connection, guard, async (request, reply) => {
    await connections.remove(authContext(request).userId, request.params.connectionId);
    return reply.status(204).send();
  });
}
