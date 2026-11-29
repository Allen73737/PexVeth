import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { REQUEST_ID_HEADER, REQUEST_ID_PATTERN } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import type { Config } from "./core/config";
import type { DatabaseHandle } from "./database/client";
import { registerErrorHandling } from "./api/plugins/error-handler";
import { registerHealthRoutes } from "./api/routes/health";

export interface AppDeps {
  config: Config;
  database: DatabaseHandle;
}

/** Build the Fastify app without listening, so tests can use `app.inject()`. */
export async function buildApp({ config, database }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: config.BODY_LIMIT_BYTES,
    requestIdHeader: false,
    genReqId: (req) => {
      const supplied = req.headers[REQUEST_ID_HEADER];
      return typeof supplied === "string" && REQUEST_ID_PATTERN.test(supplied) ? supplied : createId("request");
    },
    logger:
      config.LOG_LEVEL === "silent"
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: {
              paths: ['req.headers.authorization', 'req.headers["x-api-key"]', "req.headers.cookie", 'res.headers["set-cookie"]'],
              censor: "[REDACTED]",
            },
          },
  });

  app.addHook("onSend", async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
  });

  await app.register(cors, {
    origin: config.CORS_ORIGINS,
    exposedHeaders: [REQUEST_ID_HEADER],
  });

  registerErrorHandling(app);
  registerHealthRoutes(app, { database, startedAt: Date.now() });

  return app;
}
