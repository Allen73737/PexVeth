import type { FastifyInstance } from "fastify";
import { API_PATHS, CreateMcpServerRequestSchema, McpPromptRequestSchema, McpResourceRequestSchema, UpdateMcpServerRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { McpService } from "../../services/extensions/mcp/service";
import { authContext, parseBody, requireAuth } from "./auth";

type IdParams = { Params: { serverId: string } };

/** MCP server management (D-017). Listing works everywhere; changes and tests need the desktop engine. */
export function registerMcpRoutes(app: FastifyInstance, deps: { auth: AuthService; mcp: McpService }): void {
  const { mcp } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.mcpServers, guard, async (request) => ({ servers: await mcp.list(authContext(request).userId), available: mcp.enabled }));

  app.post(API_PATHS.mcpServers, guard, async (request, reply) => {
    const body = parseBody(CreateMcpServerRequestSchema, request.body ?? {});
    return reply.status(201).send({ server: await mcp.create(authContext(request).userId, body) });
  });

  app.patch<IdParams>(API_PATHS.mcpServer, guard, async (request) => {
    const body = parseBody(UpdateMcpServerRequestSchema, request.body);
    return { server: await mcp.update(authContext(request).userId, request.params.serverId, body) };
  });

  app.delete<IdParams>(API_PATHS.mcpServer, guard, async (request, reply) => {
    await mcp.remove(authContext(request).userId, request.params.serverId);
    return reply.status(204).send();
  });

  app.post<IdParams>(API_PATHS.mcpServerTest, guard, async (request) => mcp.test(authContext(request).userId, request.params.serverId));

  app.get(API_PATHS.mcpOffers, guard, async (request) => ({ servers: await mcp.offers(authContext(request).userId) }));

  app.post<IdParams>(API_PATHS.mcpServerResource, guard, async (request) => {
    const { uri } = parseBody(McpResourceRequestSchema, request.body);
    return mcp.text(authContext(request).userId, request.params.serverId, (c) => c.readResource(uri));
  });

  app.post<IdParams>(API_PATHS.mcpServerPrompt, guard, async (request) => {
    const body = parseBody(McpPromptRequestSchema, request.body);
    return mcp.text(authContext(request).userId, request.params.serverId, (c) => c.getPrompt(body.name, body.arguments));
  });
}
