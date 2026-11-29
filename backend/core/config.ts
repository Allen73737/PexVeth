import { z } from "zod";
import { DEFAULT_BACKEND_PORT } from "@pexveth/api-contracts";

const DEFAULT_CORS_ORIGINS = [
  "http://localhost:1420", // Vite dev server
  "http://tauri.localhost", // Tauri 2 on Windows
  "tauri://localhost", // Tauri 2 on macOS/Linux (future)
].join(",");

const ConfigSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_BACKEND_PORT),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    DATABASE_DRIVER: z.enum(["pglite", "postgres"]).default("pglite"),
    /** PGlite data directory, or "memory://" for an ephemeral in-process database. */
    PGLITE_DATA_DIR: z.string().default(".data/pglite"),
    DATABASE_URL: z.string().url().optional(),
    CORS_ORIGINS: z
      .string()
      .default(DEFAULT_CORS_ORIGINS)
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
    BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1024 * 1024),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.DATABASE_DRIVER === "postgres" && !cfg.DATABASE_URL) {
      ctx.addIssue({ code: "custom", path: ["DATABASE_URL"], message: "required when DATABASE_DRIVER=postgres" });
    }
    if (cfg.NODE_ENV === "production" && cfg.DATABASE_DRIVER === "pglite") {
      ctx.addIssue({ code: "custom", path: ["DATABASE_DRIVER"], message: "pglite is for development/test only" });
    }
  });

export type Config = z.infer<typeof ConfigSchema>;

/** Parse and validate configuration. Throws with every problem listed, so misconfiguration fails at boot. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid backend configuration:\n${problems}`);
  }
  return parsed.data;
}
