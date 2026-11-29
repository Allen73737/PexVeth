import type { FastifyInstance } from "fastify";
import { API_PATHS, type HealthResponse } from "@pexveth/api-contracts";
import type { DatabaseHandle } from "../../database/client";
import { APP_VERSION } from "../../core/version";

export function registerHealthRoutes(app: FastifyInstance, deps: { database: DatabaseHandle; startedAt: number }): void {
  app.get(API_PATHS.health, async (request, reply) => {
    let database: HealthResponse["database"];
    try {
      const latencyMs = await deps.database.ping();
      database = { status: "ok", driver: deps.database.driver, latencyMs };
    } catch (err) {
      request.log.warn({ err }, "health: database ping failed");
      database = { status: "error", driver: deps.database.driver, latencyMs: null };
    }

    const body: HealthResponse = {
      status: database.status === "ok" ? "ok" : "degraded",
      service: "pexveth-backend",
      version: APP_VERSION,
      uptimeSeconds: Math.round((Date.now() - deps.startedAt) / 100) / 10,
      database,
    };
    return reply.status(body.status === "ok" ? 200 : 503).send(body);
  });
}
