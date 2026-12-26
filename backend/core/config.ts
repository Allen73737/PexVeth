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
    /**
     * `server`: a shared deployment backed by PostgreSQL. `desktop`: the single-user local engine
     * the Windows app starts itself (D-012). It uses the embedded database and loopback only.
     */
    DEPLOYMENT: z.enum(["server", "desktop"]).default("server"),
    /** MCP servers run programs on the machine, so only the desktop engine may start them (D-017). */
    MCP_ENABLED: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === "true")),
    /** Desktop engine only: exit when this process (the PexVeth window) is gone. */
    PEXVETH_PARENT_PID: z.coerce.number().int().positive().optional(),
    /** Overrides where SQL migrations are read from (the packaged engine ships them beside its bundle). */
    MIGRATIONS_DIR: z.string().min(1).optional(),
    HOST: z.string().default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_BACKEND_PORT),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    /** Optional JSON-lines log file (same redaction as stdout). Directory must exist. */
    LOG_FILE: z.string().min(1).optional(),
    DATABASE_DRIVER: z.enum(["pglite", "postgres"]).default("pglite"),
    /** PGlite data directory, or "memory://" for an ephemeral in-process database. */
    PGLITE_DATA_DIR: z.string().default(".data/pglite"),
    DATABASE_URL: z.string().url().optional(),
    CORS_ORIGINS: z
      .string()
      .default(DEFAULT_CORS_ORIGINS)
      .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
    BODY_LIMIT_BYTES: z.coerce.number().int().positive().default(1024 * 1024),
    /**
     * HMAC key for access tokens (>= 32 chars). Required in production. In development/test an
     * ephemeral random key is used; after a restart clients transparently refresh their access token.
     */
    AUTH_TOKEN_SECRET: z.string().min(32).optional(),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** Failed sign-in attempts allowed per email+IP within the window before rate limiting. */
    AUTH_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(10),
    AUTH_ATTEMPT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(900),

    /**
     * HMAC key for API-key digests (>= 32 chars). Required in production. Changing it invalidates
     * every issued API key. Development/test use a fixed, clearly non-secret value.
     */
    API_KEY_PEPPER: z.string().min(32).optional(),
    /** Gateway requests allowed per API key per minute. */
    API_KEY_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(60),

    // Providers. Keys live only in the backend environment, never in clients (docs/SECURITY.md).
    GROQ_API_KEY: z.string().min(1).optional(),
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    NVIDIA_API_KEY: z.string().min(1).optional(),
    CLOUDFLARE_ACCOUNT_ID: z.string().min(1).optional(),
    CLOUDFLARE_API_TOKEN: z.string().min(1).optional(),
    /** Probe Ollama and LM Studio on this machine. They are skipped quietly when not running. */
    LOCAL_PROVIDERS: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    OLLAMA_BASE_URL: z.string().url().default("http://127.0.0.1:11434/v1"),
    LMSTUDIO_BASE_URL: z.string().url().default("http://127.0.0.1:1234/v1"),
    /** Any other OpenAI-compatible endpoint. */
    OPENAI_COMPATIBLE_BASE_URL: z.string().url().optional(),
    OPENAI_COMPATIBLE_API_KEY: z.string().min(1).optional(),
    /** Web search for Research. Without either, Research uses Wikipedia. */
    BRAVE_SEARCH_API_KEY: z.string().min(1).optional(),
    TAVILY_API_KEY: z.string().min(1).optional(),
    /** Its image model, if it has /images/generations. */
    OPENAI_COMPATIBLE_IMAGE_MODEL: z.string().min(1).max(200).optional(),
    /** The browser agents use, when it isn't where Edge or Chrome usually are. Any Chromium works. */
    BROWSER_PATH: z.string().min(1).optional(),
    /** A Stable Diffusion WebUI on this PC, started with --api. Looked for only when LOCAL_PROVIDERS is on. */
    SD_WEBUI_BASE_URL: z.string().url().default("http://127.0.0.1:7860"),
    /** A Whisper server on this PC: whisper.cpp's, or one that speaks OpenAI's API. Looked for only when LOCAL_PROVIDERS is on. */
    WHISPER_BASE_URL: z.string().url().default("http://127.0.0.1:8080"),
    OPENAI_COMPATIBLE_NAME: z.string().min(1).max(40).default("Custom endpoint"),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.DATABASE_DRIVER === "postgres" && !cfg.DATABASE_URL) {
      ctx.addIssue({ code: "custom", path: ["DATABASE_URL"], message: "required when DATABASE_DRIVER=postgres" });
    }
    if (cfg.NODE_ENV === "production" && cfg.DATABASE_DRIVER === "pglite" && cfg.DEPLOYMENT !== "desktop") {
      ctx.addIssue({ code: "custom", path: ["DATABASE_DRIVER"], message: "pglite is for development/test or the desktop engine only" });
    }
    if (cfg.DEPLOYMENT === "desktop" && cfg.HOST !== "127.0.0.1") {
      ctx.addIssue({ code: "custom", path: ["HOST"], message: "the desktop engine listens on 127.0.0.1 only" });
    }
    if (cfg.MCP_ENABLED === true && cfg.DEPLOYMENT !== "desktop" && cfg.NODE_ENV === "production") {
      ctx.addIssue({ code: "custom", path: ["MCP_ENABLED"], message: "MCP servers run programs on this machine; only the desktop engine may enable them" });
    }
    if (cfg.NODE_ENV === "production" && !cfg.API_KEY_PEPPER) {
      ctx.addIssue({ code: "custom", path: ["API_KEY_PEPPER"], message: "required in production" });
    }
    if (cfg.NODE_ENV === "production" && !cfg.AUTH_TOKEN_SECRET) {
      ctx.addIssue({ code: "custom", path: ["AUTH_TOKEN_SECRET"], message: "required in production" });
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

/** Whether this engine may start MCP servers: on by default only in the desktop engine (D-017). */
export function mcpEnabled(cfg: Pick<Config, "MCP_ENABLED" | "DEPLOYMENT">): boolean {
  return cfg.MCP_ENABLED ?? cfg.DEPLOYMENT === "desktop";
}
