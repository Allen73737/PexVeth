import type { FastifyInstance } from "fastify";
import { buildApp } from "../app";
import { loadConfig } from "../core/config";
import { createDatabase, type DatabaseHandle } from "../database/client";

export interface TestContext {
  app: FastifyInstance;
  database: DatabaseHandle;
  close(): Promise<void>;
}

/** Fresh in-memory PGlite database with real migrations applied, plus a non-listening app. */
export async function createTestContext(
  env: Record<string, string> = {},
  configure?: (app: FastifyInstance) => void,
): Promise<TestContext> {
  const config = loadConfig({ NODE_ENV: "test", LOG_LEVEL: "silent", PGLITE_DATA_DIR: "memory://", ...env });
  const database = await createDatabase(config);
  await database.migrate();
  const app = await buildApp({ config, database });
  configure?.(app); // test-only routes must be added before ready()
  await app.ready();
  return {
    app,
    database,
    async close() {
      await app.close();
      await database.close();
    },
  };
}
