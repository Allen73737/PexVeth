import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { REQUEST_ID_HEADER, REQUEST_ID_PATTERN } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import type { DatabaseHandle } from "./database/client";
import { registerErrorHandling } from "./api/plugins/error-handler";
import { registerHealthRoutes } from "./api/routes/health";
import { registerAuthRoutes } from "./api/routes/auth";
import { registerAiRoutes } from "./api/routes/ai";
import { registerConversationRoutes } from "./api/routes/conversations";
import { registerDocumentRoutes } from "./api/routes/documents";
import { registerProjectRoutes } from "./api/routes/projects";
import { registerCompareRoutes } from "./api/routes/compare";
import { registerCouncilRoutes } from "./api/routes/council";
import { registerMemoryRoutes } from "./api/routes/memories";
import { MemoryService } from "./services/memory/service";
import { registerModelAliasRoutes } from "./api/routes/model-aliases";
import { ModelAliasService } from "./services/api-key-management/aliases";
import { registerSkillRoutes } from "./api/routes/skills";
import { registerMcpRoutes } from "./api/routes/mcp";
import { registerAgentRoutes } from "./api/routes/agents";
import { registerLabRoutes } from "./api/routes/lab";
import { LabService } from "./services/lab/service";
import { registerImageRoutes } from "./api/routes/images";
import { CodeCompleter } from "./services/ai-router/complete";
import { ImageService } from "./services/images/service";
import { registerVoiceRoutes } from "./api/routes/voice";
import { MeetingService } from "./services/voice/meetings";
import { Transcriber } from "./services/voice/transcriber";
import { Vault } from "./core/vault";
import { registerSyncRoutes } from "./api/routes/sync";
import { registerBackupRoutes } from "./api/routes/backup";
import { BackupService } from "./services/sync/backup";
import { registerStorageRoutes } from "./api/routes/storage";
import { registerLocalModelRoutes } from "./api/routes/local-models";
import { registerWorkflowRoutes } from "./api/routes/workflows";
import { registerKnowledgeRoutes } from "./api/routes/knowledge";
import { registerTunnelRoutes } from "./api/routes/tunnel";
import { registerDeviceSyncRoutes } from "./api/routes/device-sync";
import { registerPreviewRoutes } from "./api/routes/preview";
import { registerCompanionWebRoutes } from "./api/routes/companion-web";
import { DeviceSyncService } from "./services/sync/device-sync";
import { SyncService } from "./services/sync/service";
import { StorageService } from "./services/storage/service";
import { LocalModelService, type Hardware } from "./services/local-models/service";
import { WorkflowService } from "./services/workflows/service";
import { KnowledgeService } from "./services/knowledge/service";
import { TunnelService } from "./services/tunnel/service";
import type { Forward } from "./services/tunnel/gateway";
import { chooseSearch } from "./services/research/search";
import { SemanticIndex } from "./services/project-management/semantic";
import { registerGitHubRoutes } from "./api/routes/github";
import { registerBrowserRoutes } from "./api/routes/browser";
import { BrowserService, type BrowserOptions } from "./services/browser/service";
import { registerConnectionRoutes } from "./api/routes/connections";
import { ConnectionService, type ConnectionOptions } from "./services/connections/service";
import { AgentService } from "./services/agents/service";
import { RoutineRunner } from "./services/agents/routines";
import { McpService } from "./services/extensions/mcp/service";
import { mcpEnabled, type Config } from "./core/config";
import type { McpClientOptions } from "./services/extensions/mcp/client";
import { registerGatewayRoutes } from "./api/routes/gateway";
import { registerApiKeyRoutes } from "./api/routes/api-keys";
import { ApiKeyService } from "./services/api-key-management/service";
import { ConversationService } from "./services/chat/service";
import { ProjectService } from "./services/project-management/service";
import { SkillService } from "./services/extensions/skills";
import { AuthService } from "./auth/service";
import { ProviderRegistry, providersFromConfig, type ProviderEntry } from "./providers/registry";
import { ChatRouter, type RouterOptions } from "./providers/router";

export interface AppDeps {
  config: Config;
  database: DatabaseHandle;
  /** Override the configured providers (tests point these at a local fake server). */
  providers?: ProviderEntry[];
  routerOptions?: RouterOptions;
  /** Tests launch a fixture MCP server through Node. */
  mcpOptions?: McpClientOptions;
  /** Tests replace the network for voice transcription. */
  fetchImpl?: typeof fetch;
  /** Tests use a local mail server. */
  connectionOptions?: ConnectionOptions;
  /** Tests run it without a window. */
  browserOptions?: Partial<BrowserOptions>;
  /** Tests read pages without the network. */
  fetchPage?: (url: string) => Promise<string>;
  /** Tests: hardware facts for the local model manager instead of reading this PC. */
  localModelHardware?: () => Promise<Hardware>;
  /** Tests: where cloudflared is (a stand-in), instead of searching this PC. */
  tunnelLocate?: () => Promise<string | null>;
  tunnelLaunch?: (binary: string, args: string[]) => ChildProcess;
}

/** Build the Fastify app without listening, so tests can use `app.inject()`. */
export async function buildApp({ config, database, providers, routerOptions, mcpOptions, fetchImpl, connectionOptions, fetchPage, browserOptions, localModelHardware, tunnelLocate, tunnelLaunch }: AppDeps): Promise<FastifyInstance> {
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
            ...(config.LOG_FILE ? { file: config.LOG_FILE } : {}),
            redact: {
              paths: [
                "req.headers.authorization",
                'req.headers["x-api-key"]',
                "req.headers.cookie",
                'res.headers["set-cookie"]',
                "*.password",
                "*.refreshToken",
                "*.accessToken",
              ],
              censor: "[REDACTED]",
            },
          },
  });

  app.addHook("onSend", async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
  });

  await app.register(cors, {
    origin: config.CORS_ORIGINS,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    exposedHeaders: [REQUEST_ID_HEADER],
  });

  registerErrorHandling(app);
  registerHealthRoutes(app, { database, startedAt: Date.now() });

  const auth = new AuthService(database.db, config);
  if (auth.ephemeralSecret && config.NODE_ENV === "development") {
    app.log.warn("AUTH_TOKEN_SECRET is not set; using an ephemeral signing key (development only).");
  }
  registerAuthRoutes(app, { auth });

  const registry = new ProviderRegistry(providers ?? providersFromConfig(config));
  const router = new ChatRouter(registry, routerOptions);
  registerAiRoutes(app, { auth, registry, router, completer: new CodeCompleter(router, config.OLLAMA_BASE_URL, fetchImpl) });
  // Ollama on this PC. A finished download or removal refreshes the model list so chat sees it at once.
  const localModels = new LocalModelService(config.OLLAMA_BASE_URL, mcpEnabled(config) && config.LOCAL_PROVIDERS, fetchImpl, localModelHardware, () => {
    void registry.catalog({ refresh: true });
  });
  registerLocalModelRoutes(app, { auth, localModels });
  registerCompareRoutes(app, { auth, router });
  registerCouncilRoutes(app, { auth, router });
  const memories = new MemoryService(database.db);
  registerMemoryRoutes(app, { auth, memories });
  const projects = new ProjectService(database.db);
  const vault = new Vault(config);
  const mcp = new McpService(database.db, mcpEnabled(config), vault, mcpOptions);
  app.addHook("onClose", async () => mcp.closeAll());
  const conversations = new ConversationService(database.db, new SemanticIndex(database.db, registry));
  // Like MCP, only the desktop engine reaches out to the user's own accounts.
  const connections = new ConnectionService(database.db, vault, mcpEnabled(config), { ...(fetchImpl ? { fetchImpl } : {}), ...connectionOptions });
  registerConnectionRoutes(app, { auth, connections });
  registerGitHubRoutes(app, { auth, connections });
  const browser = new BrowserService(mcpEnabled(config), {
    // Beside the database, so it goes with the rest of the app's data.
    dir: config.PGLITE_DATA_DIR.startsWith("memory://") ? join(tmpdir(), `pexveth-browser-${process.pid}`) : join(dirname(resolve(config.PGLITE_DATA_DIR)), "agent-browser"),
    path: config.BROWSER_PATH,
    ...browserOptions,
  });
  registerBrowserRoutes(app, { auth, browser });
  app.addHook("onClose", () => browser.closeAll());
  const agents = new AgentService(database.db, mcp, connections, browser);
  const search = chooseSearch({ brave: config.BRAVE_SEARCH_API_KEY, tavily: config.TAVILY_API_KEY }, fetchImpl);
  registerConversationRoutes(app, { auth, router, conversations, projects, memories, mcp, agents, search, ...(fetchPage ? { fetchPage } : {}) });
  registerAgentRoutes(app, { auth, agents, router });
  const transcriber = new Transcriber(config, fetchImpl);
  registerVoiceRoutes(app, { auth, transcriber, meetings: new MeetingService({ db: database.db, router, transcriber, conversations }) });
  // Pictures from words (D-045).
  const images = new ImageService(config, fetchImpl);
  registerImageRoutes(app, { auth, images, conversations });
  const routines = new RoutineRunner({ agents, conversations, projects, router, search, log: app.log });
  // Tests drive ticks themselves.
  if (config.NODE_ENV !== "test") routines.start();
  app.addHook("onClose", () => routines.stop());
  registerMcpRoutes(app, { auth, mcp });
  // Files on this PC: the desktop engine only, like MCP.
  const sync = new SyncService(database.db, vault, mcpEnabled(config));
  registerSyncRoutes(app, { auth, sync });
  const pgliteDir = database.driver === "pglite" && !config.PGLITE_DATA_DIR.startsWith("memory://") ? config.PGLITE_DATA_DIR : null;
  registerStorageRoutes(app, { auth, storage: new StorageService(database.db, mcpEnabled(config), pgliteDir) });
  const backups = new BackupService(database.db, vault, mcpEnabled(config));
  registerBackupRoutes(app, { auth, backups });
  if (backups.available && config.NODE_ENV !== "test") {
    const check = () => void backups.runDue().catch((err: unknown) => app.log.warn({ err }, "backup failed"));
    const hourly = setInterval(check, 60 * 60_000);
    // Soon after start, so a PC that is never on for an hour still gets its daily backup.
    const first = setTimeout(check, 2 * 60_000);
    hourly.unref();
    first.unref();
    app.addHook("onClose", async () => {
      clearInterval(hourly);
      clearTimeout(first);
    });
  }
  // Live cross-device handoff + mobile/web Companion app (works on both desktop and server).
  const deviceSync = new DeviceSyncService(database.db);
  registerDeviceSyncRoutes(app, { auth, deviceSync });
  registerCompanionWebRoutes(app);
  registerPreviewRoutes(app, config.CORS_ORIGINS);
  if (sync.available && config.NODE_ENV !== "test") {
    const every = setInterval(() => {
      void sync.owners().then(async (owners) => {
        for (const owner of owners) await sync.run(owner).catch((err: unknown) => app.log.warn({ err }, "sync failed"));
      });
    }, 5 * 60_000);
    every.unref();
    app.addHook("onClose", async () => clearInterval(every));
  }
  // Automations (D-032). Desktop only: steps call web addresses and send email as the PC's owner.
  const workflows = new WorkflowService({ db: database.db, vault, router, conversations, connections, images, browser, ...(fetchImpl ? { fetchImpl } : {}), log: app.log }, mcpEnabled(config));
  registerWorkflowRoutes(app, { auth, workflows });
  if (config.NODE_ENV !== "test") workflows.startBackground();
  app.addHook("onClose", () => workflows.stop());
  // One search over everything (D-034). Folders are desktop only; in-app sources work everywhere.
  registerKnowledgeRoutes(app, { auth, knowledge: new KnowledgeService(database.db, registry, router, connections, mcpEnabled(config)) });
  // Phone access through a Cloudflare quick tunnel (D-035). Its gateway passes a short list of routes to
  // this same app in-process, so the engine's own port is never what the tunnel reaches.
  const forward: Forward = async (req) => {
    const res = await app.inject({ method: req.method as "GET", url: req.path, headers: req.headers, ...(req.body !== undefined ? { payload: req.body } : {}) });
    return { status: res.statusCode, type: String(res.headers["content-type"] ?? "application/json"), body: res.body };
  };
  const tunnel = new TunnelService(mcpEnabled(config), forward, tunnelLocate, tunnelLaunch);
  registerTunnelRoutes(app, { auth, tunnel });
  app.addHook("onClose", async () => void (await tunnel.stop()));
  registerDocumentRoutes(app, { auth });
  registerProjectRoutes(app, { auth, projects });
  registerSkillRoutes(app, { auth, skills: new SkillService(database.db) });
  // Test prompts scored on several models (D-046).
  const lab = new LabService({ db: database.db, registry, router, log: app.log, ...(routerOptions?.sleep ? { sleep: routerOptions.sleep } : {}) });
  registerLabRoutes(app, { auth, lab });
  app.addHook("onClose", () => lab.close());
  const keys = new ApiKeyService(database.db, config);
  registerApiKeyRoutes(app, { auth, keys });
  const aliases = new ModelAliasService(database.db);
  registerModelAliasRoutes(app, { auth, aliases });
  registerGatewayRoutes(app, { keys, registry, router, aliases, images });

  return app;
}
