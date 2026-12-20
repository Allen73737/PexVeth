import type { FastifyInstance } from "fastify";
import { API_PATHS, SetUpSyncRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { SyncService } from "../../services/sync/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** Sync between the user's PCs (D-029). The passphrase goes in and never comes back. */
export function registerSyncRoutes(app: FastifyInstance, deps: { auth: AuthService; sync: SyncService }): void {
  const { sync } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.sync, guard, async (request) => ({ available: sync.available, settings: await sync.settings(authContext(request).userId) }));

  app.put(API_PATHS.sync, guard, async (request) => {
    const { folder, passphrase } = parseBody(SetUpSyncRequestSchema, request.body);
    const ownerId = authContext(request).userId;
    await sync.configure(ownerId, folder, passphrase);
    return { report: await sync.run(ownerId) };
  });

  app.post(API_PATHS.syncRun, guard, async (request) => ({ report: await sync.run(authContext(request).userId) }));

  app.delete(API_PATHS.sync, guard, async (request, reply) => {
    await sync.disable(authContext(request).userId);
    return reply.status(204).send();
  });
}
