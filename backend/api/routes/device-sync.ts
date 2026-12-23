import type { FastifyInstance } from "fastify";
import {
  API_PATHS,
  CreateSyncCommandRequestSchema,
  DeviceHeartbeatRequestSchema,
  PairDeviceRequestSchema,
  UpdateSyncCommandRequestSchema,
} from "@pexveth/api-contracts";
import type { AuthService } from "../../auth/service";
import { AttemptLimiter } from "../../auth/rate-limiter";
import { AppError } from "../../core/errors";
import type { DeviceSyncService } from "../../services/sync/device-sync";
import { authContext, parseBody, requireAuth } from "./auth";

/** Live cross-device sync, single-use phone/web pairing, and remote continuation commands. */
export function registerDeviceSyncRoutes(
  app: FastifyInstance,
  deps: { auth: AuthService; deviceSync: DeviceSyncService },
): void {
  const { deviceSync } = deps;
  const guard = { preHandler: requireAuth(deps.auth) };
  const pairLimiter = new AttemptLimiter(12, 10 * 60_000);

  app.get(API_PATHS.deviceSyncState, guard, async (request) => deviceSync.state(authContext(request).userId));

  app.put(API_PATHS.deviceSyncHeartbeat, { ...guard, bodyLimit: 2 * 1024 * 1024 }, async (request) => {
    const body = parseBody(DeviceHeartbeatRequestSchema, request.body);
    return { device: await deviceSync.heartbeat(authContext(request).userId, body) };
  });

  app.post(API_PATHS.deviceSyncPairCode, guard, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return deviceSync.createPairCode(authContext(request).userId);
  });

  /** Exchanges a single-use pairing code for a real phone/web session (rate-limited). */
  app.post(API_PATHS.deviceSyncPair, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const limitKey = `pair:${request.ip}`;
    const wait = pairLimiter.retryAfter(limitKey);
    if (wait > 0) {
      throw new AppError("rate_limited", "Too many pairing attempts. Try again later.", { retryAfterSeconds: wait });
    }
    const body = parseBody(PairDeviceRequestSchema, request.body);
    let userId: string;
    try {
      userId = await deviceSync.consumePairCode(body.code);
    } catch (err) {
      pairLimiter.recordFailure(limitKey);
      throw err;
    }
    pairLimiter.reset(limitKey);
    return deps.auth.issueSessionForUser(userId, body.device, { ip: request.ip });
  });

  app.post(API_PATHS.deviceSyncCommands, { ...guard, bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const body = parseBody(CreateSyncCommandRequestSchema, request.body);
    return reply.status(201).send({ command: await deviceSync.createCommand(authContext(request).userId, body) });
  });

  app.patch<{ Params: { commandId: string } }>(API_PATHS.deviceSyncCommand, guard, async (request) => {
    const body = parseBody(UpdateSyncCommandRequestSchema, request.body);
    return { command: await deviceSync.updateCommand(authContext(request).userId, request.params.commandId, body) };
  });
}
