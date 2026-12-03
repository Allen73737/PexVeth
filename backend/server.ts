import { existsSync } from "node:fs";
import { buildApp } from "./app";
import { loadConfig } from "./core/config";
import { createDatabase } from "./database/client";

async function main(): Promise<void> {
  // Local overrides for development. Real environment variables always win, and .env is git-ignored.
  if (process.env.NODE_ENV !== "production" && existsSync(".env")) process.loadEnvFile(".env");
  const config = loadConfig();
  const database = await createDatabase(config);
  await database.migrate();

  const app = await buildApp({ config, database });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, "shutting down");
    try {
      await app.close();
      await database.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "error during shutdown");
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  // The desktop engine must not outlive the window that started it, even after a crash.
  const parentPid = config.PEXVETH_PARENT_PID;
  if (parentPid) {
    // Normal exit: the app closes our stdin, and we close the database cleanly before exiting.
    // (Windows has no SIGTERM for child processes; a hard kill can leave PGlite's files damaged.)
    process.stdin.on("end", () => void shutdown("stdin-closed"));
    process.stdin.on("error", () => void shutdown("stdin-error"));
    process.stdin.resume();
  }
  if (parentPid) {
    setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        void shutdown("parent-exit");
      }
    }, 2000).unref();
  }

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
