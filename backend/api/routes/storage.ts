import type { FastifyInstance } from "fastify";
import { API_PATHS, ClearActivityRequestSchema } from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import type { StorageService } from "../../services/storage/service";
import { authContext, parseBody, requireAuth } from "./auth";

/** What uses space, compacting, and clearing old activity (D-030). */
export function registerStorageRoutes(app: FastifyInstance, deps: { auth: AuthService; storage: StorageService }): void {
  const { storage } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.storage, guard, async (request) => storage.report(authContext(request).userId));

  app.post(API_PATHS.storageCompact, guard, async (request) => storage.compact(authContext(request).userId));

  app.post(API_PATHS.storageAuditClear, guard, async (request) => {
    const { olderThanDays } = parseBody(ClearActivityRequestSchema, request.body);
    return { removed: await storage.clearActivity(authContext(request).userId, olderThanDays) };
  });
}
