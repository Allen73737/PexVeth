import type { FastifyInstance } from "fastify";
import { API_PATHS, StartTunnelRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { TunnelService } from "../../services/tunnel/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Turning phone access on and off (D-035). Reachable only on this PC: the tunnel's gateway never forwards it. */
export function registerTunnelRoutes(app: FastifyInstance, deps: { auth: AuthService; tunnel: TunnelService }): void {
  const { tunnel } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  const noStore = { onSend: async (_req: unknown, reply: { header: (k: string, v: string) => unknown }, payload: unknown) => (reply.header("cache-control", "no-store"), payload) };

  app.get(API_PATHS.tunnel, { ...guard, ...noStore }, async () => tunnel.status());
  app.post(API_PATHS.tunnel, { ...guard, ...noStore }, async (request) => {
    authContext(request);
    return tunnel.start(parseBody(StartTunnelRequestSchema, request.body ?? {}).webhooks);
  });
  app.delete(API_PATHS.tunnel, { ...guard, ...noStore }, async () => tunnel.stop());
}
