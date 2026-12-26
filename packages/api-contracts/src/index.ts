/**
 * HTTP contract between PexVeth clients and the backend.
 * docs/API_DOCUMENTATION.md must agree with this file.
 */
import { z } from "zod";
import { BROWSER_MAX_ACTIONS, BrowserActionSchema } from "./browser";
import { PictureShapeSchema } from "./pictures";
import { DeviceInfoSchema, EmailSchema, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./common";

export const ReasoningEffortSchema = z.enum(["low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

export const SMART_MODELS = [
  "pexveth/auto",
  "pexveth-fast",
  "pexveth-smart",
  "pexveth-code",
  "pexveth-reasoning",
  "pexveth-vision",
] as const;

export const API_PATHS = {
  health: "/health",
  authRegister: "/v1/auth/register",
  authLogin: "/v1/auth/login",
  authRefresh: "/v1/auth/refresh",
  authLogout: "/v1/auth/logout",
  authMe: "/v1/auth/me",
  authSessions: "/v1/auth/sessions",
  authSession: "/v1/auth/sessions/:sessionId",
  authPassword: "/v1/auth/password",
  authRecovery: "/v1/auth/recovery",
  authRecover: "/v1/auth/recover",
  backup: "/v1/backup",
  backupRun: "/v1/backup/run",
  backupFiles: "/v1/backup/files",
  backupPreview: "/v1/backup/preview",
  backupRestore: "/v1/backup/restore",
  providers: "/v1/providers",
  models: "/v1/models",
  embeddingModels: "/v1/models/embeddings",
  chatStream: "/v1/chat/stream",
  /** The isolated page previews run in. */
  preview: "/preview",
  completeCode: "/v1/code/complete",
  chatCompare: "/v1/chat/compare",
  chatCouncil: "/v1/chat/council",
  routerMetrics: "/v1/router/metrics",
  memories: "/v1/memories",
  memory: "/v1/memories/:memoryId",
  conversations: "/v1/conversations",
  conversation: "/v1/conversations/:conversationId",
  conversationFolders: "/v1/conversations/folders",
  conversationReply: "/v1/conversations/:conversationId/reply",
  conversationBranch: "/v1/conversations/:conversationId/branch",
  documentExtract: "/v1/documents/extract",
  projects: "/v1/projects",
  project: "/v1/projects/:projectId",
  projectDocuments: "/v1/projects/:projectId/documents",
  projectDocument: "/v1/projects/:projectId/documents/:documentId",
  skills: "/v1/skills",
  skill: "/v1/skills/:skillId",
  /** Where speech is turned into text. */
  voice: "/v1/voice",
  voiceTranscribe: "/v1/voice/transcribe",
  meetings: "/v1/meetings",
  meeting: "/v1/meetings/:meetingId",
  meetingAudio: "/v1/meetings/:meetingId/audio",
  meetingNotes: "/v1/meetings/:meetingId/notes",
  meetingChat: "/v1/meetings/:meetingId/chat",
  labSets: "/v1/lab/sets",
  labSet: "/v1/lab/sets/:setId",
  labSetRuns: "/v1/lab/sets/:setId/runs",
  labRun: "/v1/lab/runs/:runId",
  labRunStop: "/v1/lab/runs/:runId/stop",
  pictureMakers: "/v1/pictures/makers",
  conversationPicture: "/v1/conversations/:conversationId/picture",
  agents: "/v1/agents",
  agentDraft: "/v1/agents/draft",
  agent: "/v1/agents/:agentId",
  agentMemories: "/v1/agents/:agentId/memories",
  agentMemory: "/v1/agents/:agentId/memories/:memoryId",
  agentNotes: "/v1/agents/:agentId/notes",
  agentNote: "/v1/agents/:agentId/notes/:noteId",
  agentReminders: "/v1/agents/reminders",
  agentReminder: "/v1/agents/reminders/:reminderId",
  sync: "/v1/sync",
  syncRun: "/v1/sync/run",
  storage: "/v1/storage",
  storageCompact: "/v1/storage/compact",
  storageAuditClear: "/v1/storage/audit/clear",
  localModels: "/v1/local-models",
  localModelPull: "/v1/local-models/pull",
  localModelPullCancel: "/v1/local-models/pull/cancel",
  localModelRemove: "/v1/local-models/remove",
  localModelBenchmark: "/v1/local-models/benchmark",
  workflows: "/v1/workflows",
  workflow: "/v1/workflows/:workflowId",
  workflowRunNow: "/v1/workflows/:workflowId/run",
  workflowHook: "/v1/workflows/:workflowId/hook",
  workflowRuns: "/v1/workflows/:workflowId/runs",
  workflowRun: "/v1/workflow-runs/:runId",
  workflowRunDecide: "/v1/workflow-runs/:runId/decide",
  workflowRunCancel: "/v1/workflow-runs/:runId/cancel",
  tunnel: "/v1/tunnel",
  knowledgeSearch: "/v1/knowledge/search",
  knowledgeAnswer: "/v1/knowledge/answer",
  knowledgeFolders: "/v1/knowledge/folders",
  knowledgeFolder: "/v1/knowledge/folders/:folderId",
  knowledgeFolderReindex: "/v1/knowledge/folders/:folderId/reindex",
  /** Starts a workflow from outside PexVeth. The token is the only key, so it is long and secret. */
  hook: "/hooks/:token",
  deviceSyncState: "/v1/device-sync/state",
  deviceSyncHeartbeat: "/v1/device-sync/heartbeat",
  deviceSyncPairCode: "/v1/device-sync/pair-code",
  deviceSyncPair: "/v1/device-sync/pair",
  deviceSyncCommands: "/v1/device-sync/commands",
  deviceSyncCommand: "/v1/device-sync/commands/:commandId",
  githubIssues: "/v1/github/issues",
  githubIssue: "/v1/github/issues/:number",
  githubPulls: "/v1/github/pulls",
  /** GET its state, POST to open it, DELETE to close it (`?data=true` also forgets its sign-ins). */
  browser: "/v1/browser",
  browserPick: "/v1/browser/pick",
  /** Ends the recording and returns its steps. */
  browserRecorded: "/v1/browser/recorded",
  connections: "/v1/connections",
  connection: "/v1/connections/:connectionId",
  mcpServers: "/v1/mcp-servers",
  mcpServer: "/v1/mcp-servers/:serverId",
  mcpServerTest: "/v1/mcp-servers/:serverId/test",
  mcpOffers: "/v1/mcp-offers",
  mcpServerResource: "/v1/mcp-servers/:serverId/resource",
  mcpServerPrompt: "/v1/mcp-servers/:serverId/prompt",
  apiKeys: "/v1/api-keys",
  modelAliases: "/v1/model-aliases",
  modelAlias: "/v1/model-aliases/:aliasId",
  apiKey: "/v1/api-keys/:keyId",
  usage: "/v1/usage",
  /** OpenAI-compatible gateway, authenticated with PexVeth API keys. */
  gatewayChatCompletions: "/openai/v1/chat/completions",
  gatewayModels: "/openai/v1/models",
  gatewayEmbeddings: "/openai/v1/embeddings",
  gatewayImages: "/openai/v1/images/generations",
} as const;

export const DEFAULT_BACKEND_PORT = 7410;

export const REQUEST_ID_HEADER = "x-request-id";
/** Accepted format for client-supplied request ids. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const ErrorCodeSchema = z.enum([
  "validation_failed",
  "unauthenticated",
  "forbidden",
  "not_found",
  "conflict",
  "payload_too_large",
  "rate_limited",
  "internal_error",
  "upstream_error",
  "unavailable",
  "upstream_timeout",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ERROR_STATUS: Record<ErrorCode, number> = {
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
  upstream_error: 502,
  unavailable: 503,
  upstream_timeout: 504,
};

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string(),
    requestId: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  service: z.literal("pexveth-backend"),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  database: z.object({
    status: z.enum(["ok", "error"]),
    driver: z.enum(["pglite", "postgres"]),
    latencyMs: z.number().nonnegative().nullable(),
  }),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

// ---------------------------------------------------------------------------
// Auth (M1). Access tokens are short-lived and bearer-only; refresh tokens are
// single-use and rotate on every refresh. See docs/SECURITY.md §Authentication.
// ---------------------------------------------------------------------------

export const RegisterRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  displayName: z.string().trim().min(1).max(80).optional(),
  device: DeviceInfoSchema,
});
export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  device: DeviceInfoSchema,
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const RefreshRequestSchema = z.object({ refreshToken: z.string().min(16).max(512) });
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const UserProfileSchema = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string().nullable(),
  createdAt: z.string(),
});
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const AuthTokensSchema = z.object({
  accessToken: z.string(),
  accessTokenExpiresAt: z.string(),
  refreshToken: z.string(),
  refreshTokenExpiresAt: z.string(),
  sessionId: z.string(),
});
export type AuthTokens = z.infer<typeof AuthTokensSchema>;

export const AuthResponseSchema = z.object({ user: UserProfileSchema, tokens: AuthTokensSchema });
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const SessionSummarySchema = z.object({
  id: z.string(),
  current: z.boolean(),
  device: z.object({ name: z.string(), platform: z.enum(["windows", "android", "web"]), appVersion: z.string().nullable() }).nullable(),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
  expiresAt: z.string(),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const SessionListResponseSchema = z.object({ sessions: z.array(SessionSummarySchema) });
export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

// ---------------------------------------------------------------------------
// Providers, models and streaming chat (M2).
// ---------------------------------------------------------------------------

export const ProviderSummarySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  locality: z.enum(["cloud", "local"]),
  status: z.enum(["ok", "unavailable"]),
  message: z.string().nullable(),
  latencyMs: z.number().nullable(),
  modelCount: z.number().int().nonnegative(),
  circuit: z.enum(["closed", "open"]),
});
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;

export const ProviderListResponseSchema = z.object({ providers: z.array(ProviderSummarySchema) });
export type ProviderListResponse = z.infer<typeof ProviderListResponseSchema>;

export const ModelSummarySchema = z.object({
  /** `<provider>:<providerModelId>`; pass this back as `model` when chatting. */
  ref: z.string(),
  provider: z.string(),
  providerName: z.string(),
  locality: z.enum(["cloud", "local"]),
  providerModelId: z.string(),
  displayName: z.string(),
  capabilities: z.array(z.string()),
  contextWindow: z.number().nullable(),
  freeTier: z.boolean(),
  pricing: z.object({ inputPerMTok: z.number(), outputPerMTok: z.number() }).nullable(),
});
export type ModelSummary = z.infer<typeof ModelSummarySchema>;

export const ModelListResponseSchema = z.object({ models: z.array(ModelSummarySchema) });
/** GET /v1/models/embeddings: models that index project files for search by meaning. */
export const EmbeddingModelListResponseSchema = z.object({
  models: z.array(z.object({ ref: z.string(), displayName: z.string(), locality: z.enum(["cloud", "local"]), freeTier: z.boolean(), providerName: z.string() })),
});
export type ModelListResponse = z.infer<typeof ModelListResponseSchema>;

export const ChatTurnSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string().min(1).max(200_000),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;

export const ChatStreamRequestSchema = z.object({
  model: z.string().min(1).max(300),
  messages: z.array(ChatTurnSchema).min(1).max(500),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(1).max(64_000).optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  allowPaid: z.boolean().default(false),
  allowFallback: z.boolean().default(true),
});
export type ChatStreamRequest = z.input<typeof ChatStreamRequestSchema>;

/** A page a researched answer cites as [n]. */
export const CitationSchema = z.object({ n: z.number().int().positive(), title: z.string(), url: z.string() });
export type Citation = z.infer<typeof CitationSchema>;

/** One Server-Sent Event `data:` payload from POST /v1/chat/stream. */
export const ChatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("route"),
    model: z.string(),
    provider: z.string(),
    displayName: z.string(),
    attempt: z.number(),
    reason: z.enum(["selected", "fallback"]),
  }),
  z.object({ type: z.literal("retry"), model: z.string(), attempt: z.number(), delayMs: z.number(), error: z.string() }),
  z.object({ type: z.literal("reasoning"), text: z.string() }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({
    type: z.literal("done"),
    finishReason: z.string(),
    usage: z.object({
      inputTokens: z.number().nullable(),
      outputTokens: z.number().nullable(),
      source: z.enum(["provider_reported", "estimated"]),
    }),
    latencyMs: z.number(),
  }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string(), retryable: z.boolean() }),
  z.object({ type: z.literal("saved"), userMessageId: z.string().nullable(), assistantMessageId: z.string() }),
  /** Project files whose excerpts were added to this reply's context. */
  z.object({ type: z.literal("context"), sources: z.array(z.string()) }),
  /** Agent mode: the model called a tool. */
  z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), arguments: z.string(), needsApproval: z.boolean(), summary: z.string().optional() }),
  /** A tool finished; `content` is what the model sees (trimmed for display). */
  z.object({ type: z.literal("tool_result"), id: z.string(), name: z.string(), ok: z.boolean(), content: z.string() }),
  /** Research: what it is doing now. */
  z.object({ type: z.literal("research"), step: z.string() }),
  /** Research: the numbered pages the answer may cite. */
  z.object({ type: z.literal("citations"), citations: z.array(CitationSchema) }),
  /** The reply is paused until the user approves or declines these calls. */
  z.object({
    type: z.literal("tool_approval"),
    messageId: z.string(),
    calls: z.array(z.object({ id: z.string(), name: z.string(), arguments: z.string(), summary: z.string() })),
  }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;

// ---------------------------------------------------------------------------
// Conversations (M3). Messages are stored server-side for signed-in users.
// ---------------------------------------------------------------------------

export const ConversationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  modelRef: z.string().nullable(),
  pinned: z.boolean(),
  /** The project this chat belongs to; its instructions apply to every reply. */
  projectId: z.string().nullable().default(null),
  /** The personal agent this chat is with, if any. */
  agentId: z.string().nullable().optional(),
  /** The folder it is filed in. A folder is just this name; it exists while a chat is in it. */
  folder: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Only in search results: text around the first message that matched. */
  snippet: z.string().nullable().optional(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

/** `GET /v1/conversations?q=` searches titles and message text. */
export const CONVERSATION_SEARCH_MAX_LENGTH = 200;

export const StoredToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  arguments: z.string(),
  /** Reaches outside PexVeth (e.g. fetch_url): runs only after the user approves it. */
  needsApproval: z.boolean(),
  /** What approving allows, in words, for tools whose arguments don't say it. */
  summary: z.string().optional(),
});
export type StoredToolCall = z.infer<typeof StoredToolCallSchema>;

export const StoredMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
  /** Thinking / reasoning trace captured separately from the final answer. */
  reasoning: z.string().nullable().optional(),
  modelRef: z.string().nullable(),
  status: z.enum(["complete", "cancelled", "error", "awaiting_approval"]),
  toolCalls: z.array(StoredToolCallSchema).nullable().default(null),
  /** Images on a user message (data: URLs). */
  images: z.array(z.string()).nullable().default(null),
  toolCallId: z.string().nullable().default(null),
  toolName: z.string().nullable().default(null),
  /** Pages a researched answer cites. */
  citations: z.array(CitationSchema).nullable().optional(),
  errorCode: z.string().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  latencyMs: z.number().nullable(),
  createdAt: z.string(),
});
export type StoredMessage = z.infer<typeof StoredMessageSchema>;

export const ConversationResponseSchema = z.object({ conversation: ConversationSummarySchema });

export const ConversationListResponseSchema = z.object({ conversations: z.array(ConversationSummarySchema) });
export type ConversationListResponse = z.infer<typeof ConversationListResponseSchema>;

export const ConversationDetailSchema = z.object({
  conversation: ConversationSummarySchema.extend({ instructions: z.string().nullable() }),
  messages: z.array(StoredMessageSchema),
});
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

export const CreateConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  modelRef: z.string().max(300).optional(),
  projectId: z.string().max(64).optional(),
  agentId: z.string().max(64).optional(),
  /** Start with an exchange that already happened (e.g. the answer kept from a model comparison). */
  seed: z
    .object({
      user: z.string().trim().min(1).max(200_000),
      assistant: z.string().min(1).max(400_000),
      modelRef: z.string().min(1).max(300),
    })
    .optional(),
});

export const ChatFolderSchema = z.string().trim().min(1).max(60);

/** Renames a folder (an existing name merges the two), or with `to: null` takes its chats out of it. */
export const RenameFolderRequestSchema = z.object({ from: ChatFolderSchema, to: ChatFolderSchema.nullable() });

export const UpdateConversationRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    pinned: z.boolean().optional(),
    instructions: z.string().max(20_000).nullable().optional(),
    modelRef: z.string().max(300).nullable().optional(),
    /** Move into a project, or `null` to take it out. */
    projectId: z.string().max(64).nullable().optional(),
    folder: ChatFolderSchema.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateConversationRequest = z.infer<typeof UpdateConversationRequestSchema>;

/** Copy a conversation up to (and including) one message into a new conversation. */
export const BranchConversationRequestSchema = z.object({ fromMessageId: z.string().min(1).max(64) });

// ---------------------------------------------------------------------------
// Projects (M7). A project groups chats and gives them shared instructions.
// ---------------------------------------------------------------------------

export const PROJECT_INSTRUCTIONS_MAX = 8_000;

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  /** Indexes the project's files for search by meaning; null for keywords only. */
  embeddingModel: z.string().nullable().default(null),
  conversationCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const ProjectListResponseSchema = z.object({ projects: z.array(ProjectSchema) });
export const ProjectResponseSchema = z.object({ project: ProjectSchema });

export const CreateProjectRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(""),
  instructions: z.string().trim().max(PROJECT_INSTRUCTIONS_MAX).default(""),
});
export type CreateProjectRequest = z.input<typeof CreateProjectRequestSchema>;

export const UpdateProjectRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    instructions: z.string().trim().max(PROJECT_INSTRUCTIONS_MAX).optional(),
    embeddingModel: z.string().min(1).max(300).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

/** Project knowledge: reference files and notes. Text only; limits keep prompts and storage sane. */
export const PROJECT_DOCUMENT_MAX_CHARS = 200_000;
export const PROJECT_DOCUMENTS_MAX = 50;
export const PROJECT_KNOWLEDGE_MAX_CHARS = 2_000_000;

export const ProjectDocumentSchema = z.object({
  id: z.string(),
  kind: z.enum(["file", "note"]),
  name: z.string(),
  size: z.number().int(),
  /** First characters, for the list. */
  preview: z.string(),
  createdAt: z.string(),
});
export type ProjectDocument = z.infer<typeof ProjectDocumentSchema>;

export const ProjectDocumentListResponseSchema = z.object({ documents: z.array(ProjectDocumentSchema) });

export const CreateProjectDocumentRequestSchema = z.object({
  kind: z.enum(["file", "note"]),
  name: z.string().trim().min(1).max(200),
  content: z.string().min(1).max(PROJECT_DOCUMENT_MAX_CHARS),
});
export type CreateProjectDocumentRequest = z.infer<typeof CreateProjectDocumentRequestSchema>;

/** Sends a user message and streams the assistant reply (same SSE events as /v1/chat/stream). */
/** Images in chat: PNG, JPEG, WebP or GIF as base64 data: URLs, up to 4 per message and ~5 MB each. */
export const CHAT_IMAGES_MAX = 4;
export const CHAT_IMAGE_MAX_CHARS = 7_000_000;
export const ChatImageSchema = z
  .string()
  .max(CHAT_IMAGE_MAX_CHARS, "Image is too large (max about 5 MB)")
  .regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/, "Images must be PNG, JPEG, WebP or GIF");

export const ConversationReplyRequestSchema = z.object({
  /** Required for a new or edited message; ignored when regenerating or answering tool approvals. */
  content: z.string().trim().max(200_000).default(""),
  /** Images to send with the message, for models that can read them. */
  images: z.array(ChatImageSchema).max(CHAT_IMAGES_MAX).optional(),
  /** Agent mode: the assistant may use PexVeth's tools (see docs/API_DOCUMENTATION.md §Agent tools). */
  tools: z.boolean().default(false),
  /** Search the web first and answer with numbered citations. Not with tools or an agent. */
  research: z.boolean().default(false),
  /** Multi-round deep research (runs a second targeted search pass over initial findings). */
  deepResearch: z.boolean().default(false),
  /** Multi-pass self-critique & refinement before finalizing the answer. */
  verify: z.boolean().default(false),
  /** Inject the user's cross-model Memory Vault into the context (default on). */
  useMemory: z.boolean().default(true),
  /** Optional reasoning depth hint for thinking models. */
  reasoningEffort: ReasoningEffortSchema.optional(),
  /** Answers to a paused reply's tool approvals; continues that reply instead of sending a message. */
  toolDecisions: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        approve: z.boolean(),
        /** What happened, for a tool the desktop app ran itself (`use_computer`). Ignored for others. */
        output: z.string().max(40_000).optional(),
        /** A picture of the window for the next answer only. It is not stored. */
        image: ChatImageSchema.optional(),
      }),
    )
    .min(1)
    .max(64)
    .optional(),
  /** This client can carry out `use_computer` calls, so agents that have it may be offered it. */
  computer: z.boolean().default(false),
  model: z.string().min(1).max(300),
  allowPaid: z.boolean().default(false),
  allowFallback: z.boolean().default(true),
  temperature: z.number().min(0).max(2).optional(),
  /** Regenerate: drop messages after (and including) this assistant message before replying. */
  regenerateFrom: z.string().optional(),
  /** Edit: replace this user message (and everything after it) with `content`, then reply. */
  editFrom: z.string().optional(),
})
  .refine((v) => !(v.regenerateFrom && v.editFrom), "Use either regenerateFrom or editFrom, not both")
  .refine((v) => v.content.length > 0 || (v.images?.length ?? 0) > 0 || v.regenerateFrom || v.toolDecisions, { message: "Message is empty", path: ["content"] });
export type ConversationReplyRequest = z.input<typeof ConversationReplyRequestSchema>;

// ---------------------------------------------------------------------------
// API hub (M4): developer keys, usage, OpenAI-compatible gateway.
// ---------------------------------------------------------------------------

export const API_KEY_PREFIX = "pv_live_";

export const MonthlyBudgetUsdSchema = z.number().min(0.01).max(100_000);

export const ApiKeySummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Non-secret display handle, e.g. "pv_live_Ab3d". */
  prefix: z.string(),
  allowedModels: z.array(z.string()).nullable(),
  allowPaid: z.boolean(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  /** Spending cap per calendar month (UTC) in USD; null means none. */
  monthlyBudgetUsd: z.number().nullable().default(null),
  /** Known spend this calendar month, in USD. */
  spentThisMonthUsd: z.number().default(0),
  /** Successful requests this month whose cost is unknown (no token report or no price). */
  unpricedThisMonth: z.number().int().default(0),
});
export type ApiKeySummary = z.infer<typeof ApiKeySummarySchema>;

export const UpdateApiKeyRequestSchema = z.object({ monthlyBudgetUsd: MonthlyBudgetUsdSchema.nullable() });
export type UpdateApiKeyRequest = z.infer<typeof UpdateApiKeyRequestSchema>;

export const CreateApiKeyRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  allowedModels: z.array(z.string().min(1).max(300)).max(100).nullable().optional(),
  allowPaid: z.boolean().default(false),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
  monthlyBudgetUsd: MonthlyBudgetUsdSchema.nullable().optional(),
});
export type CreateApiKeyRequest = z.input<typeof CreateApiKeyRequestSchema>;

/** `key` is returned exactly once. It cannot be recovered later. */
export const CreateApiKeyResponseSchema = z.object({ key: z.string(), apiKey: ApiKeySummarySchema });
export type CreateApiKeyResponse = z.infer<typeof CreateApiKeyResponseSchema>;

export const ApiKeyListResponseSchema = z.object({ apiKeys: z.array(ApiKeySummarySchema) });

export const UsageResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  totals: z.object({
    requests: z.number(),
    errors: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    /** Requests whose provider did not report token usage (not counted above). */
    requestsWithoutUsage: z.number(),
    /** Known cost in USD (free models count as 0). */
    costUsd: z.number().default(0),
    /** Successful requests whose cost is unknown. */
    requestsWithoutCost: z.number().default(0),
  }),
  byModel: z.array(
    z.object({ model: z.string(), requests: z.number(), errors: z.number(), inputTokens: z.number(), outputTokens: z.number() }),
  ),
  recent: z.array(
    z.object({
      id: z.string(),
      apiKeyId: z.string().nullable(),
      requestedModel: z.string(),
      resolvedModel: z.string().nullable(),
      statusCode: z.number(),
      errorCode: z.string().nullable(),
      streamed: z.boolean(),
      inputTokens: z.number().nullable(),
      outputTokens: z.number().nullable(),
      latencyMs: z.number(),
      createdAt: z.string(),
    }),
  ),
});
export type UsageResponse = z.infer<typeof UsageResponseSchema>;

// ---------------------------------------------------------------------------
// Skills (M6/M7). Reusable prompt templates with {{variables}}, filled in before use.
// ---------------------------------------------------------------------------

export const SKILL_TEMPLATE_MAX = 8_000;
/** `{{name}}` placeholders: letters, digits, spaces, dashes and underscores. */
export const SKILL_VARIABLE_PATTERN = /\{\{\s*([A-Za-z][\w -]{0,39}?)\s*\}\}/g;

/** Distinct variable names in a template, in order of first appearance. */
export function skillVariables(template: string): string[] {
  const seen = new Set<string>();
  for (const m of template.matchAll(SKILL_VARIABLE_PATTERN)) seen.add(m[1]!.trim());
  return [...seen];
}

/** Replace every `{{name}}` with its value. Unknown variables are left as written. */
export function renderSkill(template: string, values: Record<string, string>): string {
  return template.replace(SKILL_VARIABLE_PATTERN, (whole, name: string) => values[name.trim()] ?? whole);
}

export const SkillSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  template: z.string(),
  variables: z.array(z.string()),
  useCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Skill = z.infer<typeof SkillSchema>;

export const SkillListResponseSchema = z.object({ skills: z.array(SkillSchema) });
export const SkillResponseSchema = z.object({ skill: SkillSchema });

export const CreateSkillRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).default(""),
  template: z.string().trim().min(1).max(SKILL_TEMPLATE_MAX),
});
export type CreateSkillRequest = z.input<typeof CreateSkillRequestSchema>;

export const UpdateSkillRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    description: z.string().trim().max(300).optional(),
    template: z.string().trim().min(1).max(SKILL_TEMPLATE_MAX).optional(),
    /** Record one use (the UI sends this when a skill is inserted). */
    used: z.literal(true).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateSkillRequest = z.infer<typeof UpdateSkillRequestSchema>;

// ---------------------------------------------------------------------------
// Model comparison (M8): one prompt, several models, side by side.
// ---------------------------------------------------------------------------

export const COMPARE_MAX_MODELS = 4;

export const CompareRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  /** Explicit `provider:model` refs. Choosing a model is consent to use it; there is no fallback. */
  models: z
    .array(z.string().min(1).max(300))
    .min(2)
    .max(COMPARE_MAX_MODELS)
    .refine((m) => new Set(m).size === m.length, "Pick different models")
    .refine((m) => !m.includes("auto"), "Pick specific models to compare"),
  /** Optional system instructions applied to every model. */
  instructions: z.string().max(20_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
export type CompareRequest = z.input<typeof CompareRequestSchema>;

/** Every event of one model's answer, tagged with its column. */
export const CompareStreamEventSchema = z.union([
  z.object({ type: z.literal("lane"), lane: z.number().int().min(0), event: ChatStreamEventSchema }),
  z.object({ type: z.literal("compare_done") }),
]);
export type CompareStreamEvent = z.infer<typeof CompareStreamEventSchema>;

// ---------------------------------------------------------------------------
// Model aliases (M8): named chains of models for the API, e.g. pexveth/fast.
// ---------------------------------------------------------------------------

export const MODEL_ALIAS_PREFIX = "pexveth/";
export const MODEL_ALIAS_MAX_MODELS = 5;
/** Lower-case letters, digits, dot, dash, underscore; "auto" is reserved. */
export const ModelAliasNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, "Use 1-40 lower-case letters, digits, dots, dashes or underscores")
  .refine((n) => n !== "auto", "“auto” is reserved");

const ModelRefSchema = z.string().regex(/^[a-z_]+:.+$/, "Use provider:model refs").max(300);

export const ModelAliasSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  models: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ModelAlias = z.infer<typeof ModelAliasSchema>;
export const ModelAliasListResponseSchema = z.object({ aliases: z.array(ModelAliasSchema) });
export const ModelAliasResponseSchema = z.object({ alias: ModelAliasSchema });

export const CreateModelAliasRequestSchema = z.object({
  name: ModelAliasNameSchema,
  description: z.string().trim().max(300).default(""),
  models: z
    .array(ModelRefSchema)
    .min(1)
    .max(MODEL_ALIAS_MAX_MODELS)
    .refine((m) => new Set(m).size === m.length, "Each model can appear once"),
});
export type CreateModelAliasRequest = z.input<typeof CreateModelAliasRequestSchema>;

export const UpdateModelAliasRequestSchema = z
  .object({
    description: z.string().trim().max(300).optional(),
    models: z
      .array(ModelRefSchema)
      .min(1)
      .max(MODEL_ALIAS_MAX_MODELS)
      .refine((m) => new Set(m).size === m.length, "Each model can appear once")
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateModelAliasRequest = z.infer<typeof UpdateModelAliasRequestSchema>;

// ---------------------------------------------------------------------------
// MCP servers (D-017): local tool servers the user adds; desktop engine only.
// ---------------------------------------------------------------------------

export const MCP_MAX_SERVERS = 10;
/** Lowercase letters, digits and dashes; becomes part of each tool's name. */
export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;

export const McpServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** `stdio`: a program on this PC. `http`: an online server, whose address is in `command`. */
  transport: z.enum(["stdio", "http"]).default("stdio"),
  command: z.string(),
  args: z.array(z.string()),
  /** Names of the saved keys. Their values are never returned. */
  secretNames: z.array(z.string()).default([]),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type McpServer = z.infer<typeof McpServerSchema>;

export const McpServerListResponseSchema = z.object({
  servers: z.array(McpServerSchema),
  /** False when this engine can't run MCP servers (a hosted server, or turned off). */
  available: z.boolean(),
});
export const McpServerResponseSchema = z.object({ server: McpServerSchema });

/** Environment variables for a program, or headers for an online server. `null` removes one. */
export const McpSecretsSchema = z
  .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/, "Key names use letters, digits, _ and -"), z.string().min(1).max(8_000).regex(/^[^\0\r\n]*$/, "Keys can't contain line breaks").nullable())
  .refine((v) => Object.keys(v).length <= 16, "At most 16 keys");

export const CreateMcpServerRequestSchema = z.object({
  transport: z.enum(["stdio", "http"]).default("stdio"),
  secrets: McpSecretsSchema.optional(),
  name: z.string().trim().regex(MCP_SERVER_NAME, "Use 1–24 lowercase letters, digits or dashes"),
  command: z.string().trim().min(1).max(2_000),
  args: z.array(z.string().max(1000)).max(32).default([]),
});
export type CreateMcpServerRequest = z.input<typeof CreateMcpServerRequestSchema>;

export const UpdateMcpServerRequestSchema = z
  .object({
    command: z.string().trim().min(1).max(2_000).optional(),
    secrets: McpSecretsSchema.optional(),
    args: z.array(z.string().max(1000)).max(32).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateMcpServerRequest = z.infer<typeof UpdateMcpServerRequestSchema>;

export const McpToolSummarySchema = z.object({ name: z.string(), description: z.string() });
export const McpServerTestResponseSchema = z.object({
  ok: z.boolean(),
  serverName: z.string().optional(),
  tools: z.array(McpToolSummarySchema).default([]),
  error: z.string().optional(),
});
export type McpServerTestResponse = z.infer<typeof McpServerTestResponseSchema>;

/** Things to read, and ready-made messages, that the user can bring into a chat from a server. */
export const McpResourceSchema = z.object({ uri: z.string(), name: z.string(), description: z.string() });
export const McpPromptSchema = z.object({
  name: z.string(),
  title: z.string(),
  description: z.string(),
  arguments: z.array(z.object({ name: z.string(), description: z.string(), required: z.boolean() })),
});
export const McpOffersResponseSchema = z.object({
  servers: z.array(z.object({ id: z.string(), name: z.string(), resources: z.array(McpResourceSchema), prompts: z.array(McpPromptSchema), error: z.string().optional() })),
});
export type McpResource = z.infer<typeof McpResourceSchema>;
export type McpPrompt = z.infer<typeof McpPromptSchema>;
export type McpOffers = z.infer<typeof McpOffersResponseSchema>["servers"];
export const McpResourceRequestSchema = z.object({ uri: z.string().min(1).max(4_000) });
export const McpPromptRequestSchema = z.object({ name: z.string().min(1).max(500), arguments: z.record(z.string().max(200), z.string().max(20_000)).default({}) });
export const McpTextResponseSchema = z.object({ text: z.string(), shortened: z.boolean() });

// ---------------------------------------------------------------------------
// Sync between the user's PCs (D-029).
// ---------------------------------------------------------------------------

export const SyncReportSchema = z.object({ devices: z.number(), added: z.number(), updated: z.number(), deleted: z.number(), unreadable: z.array(z.string()) });
export type SyncReport = z.infer<typeof SyncReportSchema>;
export const SyncRunResponseSchema = z.object({ report: SyncReportSchema });
export const SyncStateSchema = z.object({
  available: z.boolean(),
  settings: z.object({ folder: z.string(), lastRunAt: z.string().nullable(), lastError: z.string().nullable(), lastReport: SyncReportSchema.nullable() }).nullable(),
});
export const SetUpSyncRequestSchema = z.object({
  folder: z.string().trim().min(3).max(1_000),
  /** Every PC must use the same one. It can't be recovered. */
  passphrase: z.string().min(10, "Use at least 10 characters").max(500),
});

// ---------------------------------------------------------------------------
// Storage: what uses space, compacting, clearing old activity (D-030).
// ---------------------------------------------------------------------------

export const STORAGE_CATEGORIES = ["chats", "images", "agents", "projects", "meaning", "memories", "apiLog", "activity", "other"] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];
export const StorageUsageSchema = z.object({
  category: z.enum(STORAGE_CATEGORIES),
  /** Rows counted for this account. */
  items: z.number().int().nonnegative(),
  /** Bytes the rows take inside the database (compressed size as stored). An estimate, not disk usage. */
  bytes: z.number().int().nonnegative(),
});
export type StorageUsage = z.infer<typeof StorageUsageSchema>;
export const StorageReportSchema = z.object({
  /** Compacting and clearing activity work only in the desktop app. */
  available: z.boolean(),
  usage: z.array(StorageUsageSchema),
  /** Size of the whole database folder on disk, every account included. Null when not known (server or in-memory). */
  diskBytes: z.number().int().nonnegative().nullable(),
  /**
   * Part of diskBytes that is the database's working log (pg_wal). It is reused, not grown: Postgres keeps
   * up to about 80 MB of it, so it does not shrink when data is deleted or compacted.
   */
  logBytes: z.number().int().nonnegative().nullable(),
  /** Oldest activity entry for this account, if any. */
  oldestActivity: z.string().nullable(),
});
export type StorageReport = z.infer<typeof StorageReportSchema>;
/** Database files on disk without the working log, before and after compacting. Null when not known. */
export const CompactStorageResponseSchema = z.object({ beforeBytes: z.number().int().nullable(), afterBytes: z.number().int().nullable() });
export type CompactStorageResponse = z.infer<typeof CompactStorageResponseSchema>;
/** Recent activity is kept so sign-ins and approvals stay checkable. */
export const ACTIVITY_MIN_KEEP_DAYS = 30;
export const ClearActivityRequestSchema = z.object({ olderThanDays: z.number().int().min(ACTIVITY_MIN_KEEP_DAYS).max(3_650) });
export const ClearActivityResponseSchema = z.object({ removed: z.number().int().nonnegative() });

// ---------------------------------------------------------------------------
// Local models through Ollama on this PC (D-031).
// ---------------------------------------------------------------------------

/** gpu: fits the graphics card; cpu: runs on the processor, slower; too_big: not enough memory. */
export const ModelFitSchema = z.enum(["gpu", "cpu", "too_big"]);
export const LocalModelSchema = z.object({
  name: z.string(),
  sizeBytes: z.number(),
  modifiedAt: z.string(),
  family: z.string().nullable(),
  parameters: z.string().nullable(),
  quantization: z.string().nullable(),
  /** In memory right now. */
  loaded: z.boolean(),
  onGpu: z.boolean(),
  fit: ModelFitSchema,
});
export type LocalModel = z.infer<typeof LocalModelSchema>;
export const SuggestedModelSchema = z.object({
  name: z.string(),
  label: z.string(),
  about: z.string(),
  /** Approximate default download size from the Ollama library. */
  downloadBytes: z.number(),
  kinds: z.array(z.enum(["chat", "code", "reasoning", "vision", "tools", "embedding"])),
  installed: z.boolean(),
  fit: ModelFitSchema,
});
export type SuggestedModel = z.infer<typeof SuggestedModelSchema>;
export const PullProgressSchema = z.object({
  name: z.string(),
  status: z.enum(["starting", "preparing", "downloading", "done", "error"]),
  completedBytes: z.number(),
  totalBytes: z.number().nullable(),
  error: z.string().nullable(),
});
export type PullProgress = z.infer<typeof PullProgressSchema>;
export const LocalModelsStateSchema = z.object({
  available: z.boolean(),
  /** Ollama answered on this PC. */
  running: z.boolean(),
  version: z.string().nullable(),
  hardware: z.object({
    totalRamBytes: z.number(),
    freeRamBytes: z.number(),
    cpuThreads: z.number(),
    gpuName: z.string().nullable(),
    vramBytes: z.number().nullable(),
  }),
  installed: z.array(LocalModelSchema),
  suggested: z.array(SuggestedModelSchema),
  pulls: z.array(PullProgressSchema),
});
export type LocalModelsState = z.infer<typeof LocalModelsStateSchema>;
export const LocalModelNameRequestSchema = z.object({ name: z.string().trim().min(1).max(200) });
export const ModelBenchmarkSchema = z.object({
  name: z.string(),
  /** Answer speed measured by Ollama on this PC. */
  tokensPerSecond: z.number(),
  promptTokensPerSecond: z.number().nullable(),
  loadSeconds: z.number().nullable(),
  totalSeconds: z.number().nullable(),
  onGpu: z.boolean(),
});
export type ModelBenchmark = z.infer<typeof ModelBenchmarkSchema>;

// ---------------------------------------------------------------------------
// Workflows: triggers and steps joined on a canvas (D-032).
// ---------------------------------------------------------------------------

export const WORKFLOW_MAX_NODES = 50;
/** Text with {{key.path}} placeholders filled from earlier steps, e.g. {{trigger.body.name}} or {{summary.text}}. */
const tpl = (max = 20_000) => z.string().max(max);
const NodeKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, digits and _");
const base = { id: z.string().min(1).max(40), key: NodeKeySchema, name: z.string().trim().min(1).max(80), x: z.number(), y: z.number() };

export const HttpHeaderSchema = z.object({
  name: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/, "Letters, digits and - only"),
  /** Sent only when setting or changing it. Saved values are sealed and never sent back. */
  value: z.string().max(4_000).optional(),
  /** The value is saved; leave it as it is. */
  keep: z.boolean().optional(),
});

export const WorkflowNodeSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("trigger.manual"), config: z.object({}).default({}) }),
  z.object({
    ...base,
    type: z.literal("trigger.schedule"),
    config: z.discriminatedUnion("mode", [
      z.object({ mode: z.literal("interval"), minutes: z.number().int().min(5).max(43_200) }),
      /** Every day at this local time on this PC. */
      z.object({ mode: z.literal("daily"), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM") }),
    ]),
  }),
  z.object({ ...base, type: z.literal("trigger.webhook"), config: z.object({}).default({}) }),
  z.object({
    ...base,
    type: z.literal("trigger.email"),
    config: z.object({ account: z.string().max(200).optional(), from: z.string().max(200).optional(), subject: z.string().max(200).optional() }),
  }),
  z.object({
    ...base,
    type: z.literal("ai"),
    config: z.object({ prompt: tpl().min(1), system: tpl(10_000).optional(), model: z.string().min(1).max(200).default("auto"), json: z.boolean().default(false) }),
  }),
  z.object({ ...base, type: z.literal("agent"), config: z.object({ agentId: z.string().min(1), prompt: tpl().min(1) }) }),
  z.object({
    ...base,
    type: z.literal("http"),
    config: z.object({
      method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
      url: tpl(2_000).min(1),
      headers: z.array(HttpHeaderSchema).max(20).default([]),
      body: tpl(100_000).optional(),
    }),
  }),
  z.object({
    ...base,
    type: z.literal("condition"),
    config: z.object({
      left: tpl(),
      op: z.enum(["equals", "not_equals", "contains", "not_contains", "is_empty", "not_empty", "greater", "less", "matches"]),
      right: tpl().default(""),
    }),
  }),
  z.object({
    ...base,
    type: z.literal("set"),
    config: z.object({ fields: z.array(z.object({ key: z.string().trim().min(1).max(60), value: tpl() })).max(30), parseJson: z.boolean().default(false) }),
  }),
  /** JavaScript in a sandbox: gets `data` (earlier results by key), returns its result. */
  z.object({ ...base, type: z.literal("code"), config: z.object({ code: z.string().min(1).max(50_000) }) }),
  /** Runs the steps on its "each" branch once for every item, then carries on along "done". */
  z.object({
    ...base,
    type: z.literal("each"),
    config: z.object({ list: tpl().min(1), limit: z.number().int().min(1).max(200).default(50), keepGoing: z.boolean().default(false) }),
  }),
  z.object({ ...base, type: z.literal("approval"), config: z.object({ message: tpl(5_000).min(1) }) }),
  z.object({ ...base, type: z.literal("wait"), config: z.object({ minutes: z.number().int().min(1).max(1_440) }) }),
  z.object({
    ...base,
    type: z.literal("email.send"),
    config: z.object({
      account: z.string().max(200).optional(),
      to: tpl(1_000).min(1),
      subject: tpl(300).min(1),
      body: tpl(50_000).min(1),
      /** Sent without asking only when every recipient is on this list. Otherwise the run waits for approval. */
      sendWithoutAsking: z.array(z.email()).max(20).default([]),
    }),
  }),
  /** Makes a picture and puts it in a new chat. */
  z.object({
    ...base,
    type: z.literal("picture"),
    config: z.object({ prompt: tpl(4_000).min(1), maker: z.string().min(1, "Choose what makes the picture").max(300), shape: PictureShapeSchema.default("square"), title: tpl(200).default("") }),
  }),
  /** Uses a website the way the user showed it. */
  z.object({ ...base, type: z.literal("browser"), config: z.object({ actions: z.array(BrowserActionSchema).min(1, "Record or add at least one action").max(BROWSER_MAX_ACTIONS) }) }),
  z.object({ ...base, type: z.literal("chat.post"), config: z.object({ title: tpl(120).min(1), content: tpl(50_000).min(1) }) }),
  z.object({
    ...base,
    type: z.literal("email.list"),
    config: z.object({
      account: z.string().max(200).optional(),
      unread: z.boolean().default(false),
      from: z.string().max(200).optional(),
      days: z.number().int().min(1).max(365).default(1),
      limit: z.number().int().min(1).max(30).default(10),
    }),
  }),
]);
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;
export type WorkflowNodeType = WorkflowNode["type"];
export const WorkflowEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  /** From a condition: which answer leads here. From a repeat: the steps done for each item, or what comes after. */
  branch: z.enum(["true", "false", "each", "done"]).optional(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;
export const WorkflowGraphSchema = z.object({
  nodes: z.array(WorkflowNodeSchema).min(1).max(WORKFLOW_MAX_NODES),
  edges: z.array(WorkflowEdgeSchema).max(200),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export const WorkflowSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  graph: WorkflowGraphSchema,
  triggerType: z.enum(["manual", "schedule", "webhook", "email"]),
  nextRunAt: z.string().nullable(),
  lastRun: z.object({ id: z.string(), status: z.string(), startedAt: z.string() }).nullable(),
  updatedAt: z.string(),
});
export type Workflow = z.infer<typeof WorkflowSchema>;
export const SaveWorkflowRequestSchema = z.object({ name: z.string().trim().min(1).max(80), enabled: z.boolean().default(false), graph: WorkflowGraphSchema });
export type SaveWorkflowRequest = z.infer<typeof SaveWorkflowRequestSchema>;
export const WorkflowListResponseSchema = z.object({ workflows: z.array(WorkflowSchema), available: z.boolean() });
export const WorkflowHookSchema = z.object({ url: z.string() });

export const WorkflowStepSchema = z.object({
  nodeId: z.string(),
  status: z.enum(["succeeded", "failed", "skipped", "waiting"]),
  output: z.unknown().optional(),
  error: z.string().optional(),
  /** What the user is asked to approve, shown in full. */
  ask: z.string().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
});
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;
export const WorkflowRunSchema = z.object({
  id: z.string(),
  workflowId: z.string(),
  status: z.enum(["running", "waiting", "succeeded", "failed", "cancelled"]),
  trigger: z.enum(["manual", "schedule", "webhook", "email"]),
  graph: WorkflowGraphSchema,
  steps: z.array(WorkflowStepSchema),
  resumeAt: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;
export const WorkflowRunListResponseSchema = z.object({ runs: z.array(WorkflowRunSchema) });
export const WorkflowResponseSchema = z.object({ workflow: WorkflowSchema });
export const WorkflowRunResponseSchema = z.object({ run: WorkflowRunSchema });
export const RunWorkflowRequestSchema = z.object({ input: z.record(z.string(), z.unknown()).default({}) });
export const DecideWorkflowRunRequestSchema = z.object({ approve: z.boolean() });

// ---------------------------------------------------------------------------
// Knowledge: one search over everything PexVeth knows, with sources (D-034).
// ---------------------------------------------------------------------------

export const KNOWLEDGE_SOURCES = ["chats", "projects", "notes", "memories", "meetings", "folders", "email"] as const;
export type KnowledgeSource = (typeof KNOWLEDGE_SOURCES)[number];
export const KnowledgeSearchRequestSchema = z.object({
  query: z.string().trim().min(2).max(500),
  sources: z.array(z.enum(KNOWLEDGE_SOURCES)).min(1).default(["chats", "projects", "notes", "memories", "meetings", "folders"]),
  limit: z.number().int().min(1).max(50).default(20),
});
export type KnowledgeSearchRequest = z.infer<typeof KnowledgeSearchRequestSchema>;
export const KnowledgeHitSchema = z.object({
  id: z.string(),
  source: z.enum(KNOWLEDGE_SOURCES),
  title: z.string(),
  /** Text around the match. Matched words are wrapped in «» for highlighting. */
  snippet: z.string(),
  /** Where it is, to open it. */
  ref: z.object({
    conversationId: z.string().optional(),
    projectId: z.string().optional(),
    agentId: z.string().optional(),
    meetingId: z.string().optional(),
    folderId: z.string().optional(),
    path: z.string().optional(),
    line: z.number().optional(),
    emailUid: z.number().optional(),
    account: z.string().optional(),
  }),
  at: z.string().nullable(),
  /** How it matched: words, meaning, or both. */
  match: z.enum(["keyword", "meaning", "both"]),
});
export type KnowledgeHit = z.infer<typeof KnowledgeHitSchema>;
export const KnowledgeSearchResponseSchema = z.object({ hits: z.array(KnowledgeHitSchema), problems: z.array(z.string()) });
export type KnowledgeSearchResponse = z.infer<typeof KnowledgeSearchResponseSchema>;
export const KnowledgeAnswerRequestSchema = KnowledgeSearchRequestSchema.extend({ model: z.string().min(1).max(200).default("auto"), allowPaid: z.boolean().default(false) });
export const KnowledgeAnswerResponseSchema = z.object({ answer: z.string(), hits: z.array(KnowledgeHitSchema), model: z.string().nullable(), problems: z.array(z.string()) });
export type KnowledgeAnswerResponse = z.infer<typeof KnowledgeAnswerResponseSchema>;

export const KnowledgeFolderSchema = z.object({
  id: z.string(),
  path: z.string(),
  name: z.string(),
  status: z.enum(["indexing", "ready", "error"]),
  error: z.string().nullable(),
  fileCount: z.number(),
  chunkCount: z.number(),
  embeddingModel: z.string().nullable(),
  cloudConsent: z.boolean(),
  indexedAt: z.string().nullable(),
});
export type KnowledgeFolder = z.infer<typeof KnowledgeFolderSchema>;
export const KnowledgeFolderListResponseSchema = z.object({ folders: z.array(KnowledgeFolderSchema), available: z.boolean() });
export const AddKnowledgeFolderRequestSchema = z.object({
  path: z.string().trim().min(3).max(1_000),
  embeddingModel: z.string().min(1).max(200).nullable().default(null),
  /** Required to use a cloud embedding model: file text is sent to that provider. */
  cloudConsent: z.boolean().default(false),
});
export const UpdateKnowledgeFolderRequestSchema = AddKnowledgeFolderRequestSchema.omit({ path: true });
export const KnowledgeFolderResponseSchema = z.object({ folder: KnowledgeFolderSchema });

// ---------------------------------------------------------------------------
// Phone access from anywhere through a Cloudflare quick tunnel (D-035).
// ---------------------------------------------------------------------------

export const TunnelStatusSchema = z.object({
  available: z.boolean(),
  /** cloudflared was found on this PC. */
  installed: z.boolean(),
  state: z.enum(["off", "starting", "on", "error"]),
  url: z.string().nullable(),
  /** The address to open on the phone, with the end-to-end key after #. Secret: shown as a QR code. */
  phoneUrl: z.string().nullable(),
  webhooks: z.boolean(),
  error: z.string().nullable(),
});
export type TunnelStatus = z.infer<typeof TunnelStatusSchema>;
export const StartTunnelRequestSchema = z.object({ webhooks: z.boolean().default(false) });

// ---------------------------------------------------------------------------
// Email and calendars agents may use (D-026).
// ---------------------------------------------------------------------------

export const CONNECTIONS_MAX = 10;
export const ConnectionSchema = z.object({ id: z.string(), kind: z.enum(["email", "calendar", "github"]), name: z.string(), detail: z.string(), createdAt: z.string() });
export type Connection = z.infer<typeof ConnectionSchema>;
export const ConnectionListResponseSchema = z.object({
  connections: z.array(ConnectionSchema),
  /** False on a shared server, which never signs in to anyone's mail. */
  available: z.boolean(),
});
export const ConnectionResponseSchema = z.object({ connection: ConnectionSchema });

const MailHostSchema = z.string().trim().regex(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i, "Enter a server name such as imap.example.com");
const PortSchema = z.number().int().min(1).max(65_535);
export const CreateConnectionRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("email"),
    /** Shown to people who receive mail. */
    name: z.string().trim().min(1).max(80).regex(/^[^\r\n<>"]*$/, "Use plain characters"),
    email: z.email().max(254),
    password: z.string().min(1).max(500),
    imapHost: MailHostSchema,
    imapPort: PortSchema.default(993),
    smtpHost: MailHostSchema,
    smtpPort: PortSchema.default(465),
  }),
  z.object({ kind: z.literal("calendar"), name: z.string().trim().min(1).max(80), url: z.string().trim().min(1).max(2_000).regex(/^(https|webcal):\/\/\S+$/i, "Enter the calendar's https:// address") }),
  /** A GitHub access token, for issues and pull requests. */
  z.object({ kind: z.literal("github"), token: z.string().trim().regex(/^[A-Za-z0-9_]{20,300}$/, "That doesn't look like a GitHub token") }),
]);
export type CreateConnectionRequest = z.infer<typeof CreateConnectionRequestSchema>;

// ---------------------------------------------------------------------------
// Personal agents (D-018): a personality, tools, memory and an optional routine.
// ---------------------------------------------------------------------------

export const AGENTS_MAX = 100;
export const AGENT_MEMORIES_MAX = 100;
export const AGENT_MEMORY_MAX_CHARS = 500;
export const AGENT_NOTES_MAX = 100;
export const AGENT_NOTE_MAX_CHARS = 20_000;
export const AGENT_REMINDERS_MAX = 50;

export const AgentIconSchema = z.enum(["sparkles", "brain", "book", "code", "pen", "chart", "compass", "dumbbell", "chef", "music", "globe", "heart", "calendar", "shield"]);
export type AgentIcon = z.infer<typeof AgentIconSchema>;
export const AgentColorSchema = z.enum(["lime", "gold", "sage", "coral", "sand"]);
export type AgentColor = z.infer<typeof AgentColorSchema>;
/** What an agent may use. `memory`, `notebook` and `mcp` each stand for several tools. */
export const AgentToolSchema = z.enum([
  "memory",
  "notebook",
  "reminders",
  "team",
  "delegate_team",
  "email",
  "calendar",
  "wikipedia",
  "weather",
  "web_search",
  "search_chats",
  "read_chat",
  "calculate",
  "current_time",
  "list_projects",
  "search_project",
  "fetch_url",
  "mcp",
  "computer",
  "browser",
]);
export type AgentTool = z.infer<typeof AgentToolSchema>;
/** Only the user may switch these on: never a drafted or shared agent. */
export const PRIVILEGED_AGENT_TOOLS: readonly AgentTool[] = ["email", "calendar", "mcp", "computer", "browser"];

export const AgentRoutineSchema = z.object({
  prompt: z.string().trim().min(1).max(4_000),
  everyHours: z.number().int().min(1).max(720),
  nextAt: z.iso.datetime(),
});
export type AgentRoutine = z.infer<typeof AgentRoutineSchema>;

const agentFields = {
  name: z.string().trim().min(1).max(40),
  description: z.string().trim().max(200),
  instructions: z.string().trim().min(1).max(8_000),
  icon: AgentIconSchema,
  color: AgentColorSchema,
  modelRef: z.string().min(1).max(300),
  tools: z.array(AgentToolSchema).max(AgentToolSchema.options.length),
  starters: z.array(z.string().trim().min(1).max(200)).max(4),
  routine: AgentRoutineSchema.nullable(),
};

export const AgentInputSchema = z.object(agentFields);
export type AgentInput = z.infer<typeof AgentInputSchema>;
export const UpdateAgentRequestSchema = z
  .object(agentFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateAgentRequest = z.infer<typeof UpdateAgentRequestSchema>;

export const AgentSchema = z.object({ ...agentFields, id: z.string(), createdAt: z.string(), updatedAt: z.string() });
export type Agent = z.infer<typeof AgentSchema>;
export const AgentListResponseSchema = z.object({ agents: z.array(AgentSchema) });
export const AgentResponseSchema = z.object({ agent: AgentSchema });

export const AgentMemorySchema = z.object({ id: z.string(), content: z.string(), createdAt: z.string() });
export type AgentMemory = z.infer<typeof AgentMemorySchema>;
export const AgentMemoryListResponseSchema = z.object({ memories: z.array(AgentMemorySchema) });

export const AgentNoteSchema = z.object({ id: z.string(), title: z.string(), content: z.string(), updatedAt: z.string() });
export type AgentNote = z.infer<typeof AgentNoteSchema>;
export const AgentNoteListResponseSchema = z.object({ notes: z.array(AgentNoteSchema) });

export const AgentReminderSchema = z.object({ id: z.string(), agentId: z.string(), text: z.string(), dueAt: z.string() });
export type AgentReminder = z.infer<typeof AgentReminderSchema>;
export const AgentReminderListResponseSchema = z.object({ reminders: z.array(AgentReminderSchema) });

export const DraftAgentRequestSchema = z.object({
  idea: z.string().trim().min(3).max(2_000),
  /** An agent to change instead of designing a new one. It need not be complete. */
  current: z
    .object({
      name: z.string().max(40),
      description: z.string().max(200),
      instructions: z.string().max(8_000),
      icon: AgentIconSchema,
      color: AgentColorSchema,
      tools: z.array(AgentToolSchema).max(AgentToolSchema.options.length),
      starters: z.array(z.string().max(200)).max(4),
    })
    .optional(),
  model: z.string().min(1).max(300),
  allowPaid: z.boolean().default(false),
});

/** Control of the PC; the desktop app runs these calls itself (D-019). */
export const COMPUTER_TOOL = "use_computer";

/** Written by a model, so it never gets the far-reaching tools, and it is lenient: text is cut to size and unknown choices fall back. */
export const AgentDraftSchema = z.object({
  name: z.string().trim().min(1).transform((v) => v.slice(0, 40)),
  description: z.string().trim().transform((v) => v.slice(0, 200)).catch(""),
  instructions: z.string().trim().min(1).transform((v) => v.slice(0, 8_000)),
  icon: AgentIconSchema.catch("sparkles"),
  color: AgentColorSchema.catch("lime"),
  tools: z.array(z.unknown()).transform((v) => AgentToolSchema.options.filter((t) => !PRIVILEGED_AGENT_TOOLS.includes(t) && v.includes(t))).catch([]),
  starters: z
    .array(z.unknown())
    .transform((v) => v.filter((s): s is string => typeof s === "string" && !!s.trim()).slice(0, 4).map((s) => s.trim().slice(0, 200)))
    .catch([]),
});
export type AgentDraft = z.infer<typeof AgentDraftSchema>;
export const AgentDraftResponseSchema = z.object({ draft: AgentDraftSchema });

/** One short voice message as a data: URL (about 8 MB at most). */
export const TranscribeRequestSchema = z.object({ audio: z.string().max(11_000_000).regex(/^data:audio\/(webm|ogg|mp4|wav)(;codecs=[\w.]+)?;base64,/, "Unsupported audio") });
export const TranscribeResponseSchema = z.object({ text: z.string() });

// ---------------------------------------------------------------------------
// Council Mode (Mixture-of-Agents with peer critique & synthesis).
// ---------------------------------------------------------------------------

export const COUNCIL_MAX_MODELS = 4;

export const CouncilRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  models: z
    .array(z.string().min(1).max(300))
    .min(2)
    .max(COUNCIL_MAX_MODELS)
    .refine((m) => new Set(m).size === m.length, "Pick different models")
    .refine((m) => !m.includes("auto"), "Pick specific models for the council"),
  /** Model that synthesizes the winning answer (explicit ref, smart profile, or "auto"). */
  judgeModel: z.string().min(1).max(300).default("auto"),
  /** Run an anonymous peer-review / cross-critique round before synthesis. */
  critique: z.boolean().default(true),
  instructions: z.string().max(20_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
export type CouncilRequest = z.input<typeof CouncilRequestSchema>;

export const CouncilStageSchema = z.enum(["drafting", "critiquing", "synthesizing"]);
export type CouncilStage = z.infer<typeof CouncilStageSchema>;

export const CouncilStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("stage"), stage: CouncilStageSchema }),
  z.object({ type: z.literal("draft"), lane: z.number().int().min(0), model: z.string(), event: ChatStreamEventSchema }),
  z.object({ type: z.literal("critique"), lane: z.number().int().min(0), model: z.string(), event: ChatStreamEventSchema }),
  z.object({ type: z.literal("synthesis"), model: z.string(), event: ChatStreamEventSchema }),
  z.object({ type: z.literal("council_done"), judgeModel: z.string(), totalMs: z.number().nonnegative() }),
]);
export type CouncilStreamEvent = z.infer<typeof CouncilStreamEventSchema>;

// ---------------------------------------------------------------------------
// Adaptive Router live telemetry.
// ---------------------------------------------------------------------------

export const RouterMetricSchema = z.object({
  model: z.string(),
  provider: z.string(),
  successes: z.number().int().nonnegative(),
  failures: z.number().int().nonnegative(),
  avgLatencyMs: z.number().nullable(),
  avgTtftMs: z.number().nullable(),
  lastLatencyMs: z.number().nullable(),
  lastErrorAt: z.string().nullable(),
});
export type RouterMetric = z.infer<typeof RouterMetricSchema>;
export const RouterMetricsResponseSchema = z.object({ metrics: z.array(RouterMetricSchema) });

// ---------------------------------------------------------------------------
// Universal Cross-Model Memory Vault.
// ---------------------------------------------------------------------------

export const USER_MEMORIES_MAX = 100;
export const USER_MEMORY_MAX_CHARS = 500;
export const MemoryCategorySchema = z.enum(["preference", "stack", "goal", "fact", "style"]);
export type MemoryCategory = z.infer<typeof MemoryCategorySchema>;

export const UserMemorySchema = z.object({
  id: z.string(),
  category: MemoryCategorySchema,
  content: z.string(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type UserMemory = z.infer<typeof UserMemorySchema>;

export const UserMemoryListResponseSchema = z.object({ memories: z.array(UserMemorySchema) });
export const UserMemoryResponseSchema = z.object({ memory: UserMemorySchema });

export const CreateUserMemoryRequestSchema = z.object({
  category: MemoryCategorySchema.default("fact"),
  content: z.string().trim().min(1).max(USER_MEMORY_MAX_CHARS),
  enabled: z.boolean().default(true),
});
export type CreateUserMemoryRequest = z.input<typeof CreateUserMemoryRequestSchema>;

export const UpdateUserMemoryRequestSchema = z
  .object({
    category: MemoryCategorySchema.optional(),
    content: z.string().trim().min(1).max(USER_MEMORY_MAX_CHARS).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");
export type UpdateUserMemoryRequest = z.infer<typeof UpdateUserMemoryRequestSchema>;

// ---------------------------------------------------------------------------
// Live Device Sync & Phone/Web Companion Handoff.
// ---------------------------------------------------------------------------

export const StudioSyncTabSchema = z.object({
  path: z.string().max(500),
  content: z.string().max(40_000),
  modified: z.boolean().default(false),
});
export type StudioSyncTab = z.infer<typeof StudioSyncTabSchema>;

export const StudioSyncRunSchema = z.object({
  command: z.string().max(1_000),
  output: z.string().max(16_000),
  exitCode: z.number().int().nullable(),
  running: z.boolean(),
  dir: z.string().max(500).default(""),
});

export const StudioSyncMessageSchema = z.object({
  id: z.string().max(100),
  role: z.enum(["user", "assistant"]),
  content: z.string().max(20_000),
  model: z.string().max(200).optional(),
});

export const StudioSyncSnapshotSchema = z.object({
  projectName: z.string().max(200).nullable(),
  activePath: z.string().max(500).nullable(),
  tabs: z.array(StudioSyncTabSchema).max(12).default([]),
  assistantMessages: z.array(StudioSyncMessageSchema).max(24).default([]),
  lastRun: StudioSyncRunSchema.nullable().default(null),
});
export type StudioSyncSnapshot = z.infer<typeof StudioSyncSnapshotSchema>;

export const SyncedDeviceSchema = z.object({
  id: z.string(),
  deviceName: z.string(),
  platform: z.enum(["windows", "android", "web"]),
  activeWorkspace: z.string(),
  activeConversationId: z.string().nullable(),
  studioSnapshot: StudioSyncSnapshotSchema.nullable(),
  updatedAt: z.string(),
  lastSeenAt: z.string(),
});
export type SyncedDevice = z.infer<typeof SyncedDeviceSchema>;

export const DeviceHeartbeatRequestSchema = z.object({
  deviceId: z.string().trim().min(4).max(100),
  deviceName: z.string().trim().min(1).max(120),
  platform: z.enum(["windows", "android", "web"]),
  activeWorkspace: z.string().trim().min(1).max(40),
  activeConversationId: z.string().max(100).nullable().optional(),
  studioSnapshot: StudioSyncSnapshotSchema.nullable().optional(),
});
export type DeviceHeartbeatRequest = z.infer<typeof DeviceHeartbeatRequestSchema>;

export const SyncCommandKindSchema = z.enum(["studio_prompt", "studio_edit", "open_chat"]);
export type SyncCommandKind = z.infer<typeof SyncCommandKindSchema>;

export const SyncCommandPayloadSchema = z.object({
  prompt: z.string().max(20_000).optional(),
  path: z.string().max(500).optional(),
  content: z.string().max(100_000).optional(),
  conversationId: z.string().max(100).optional(),
});
export type SyncCommandPayload = z.infer<typeof SyncCommandPayloadSchema>;

export const SyncCommandSchema = z.object({
  id: z.string(),
  targetDeviceId: z.string().nullable(),
  kind: SyncCommandKindSchema,
  payload: SyncCommandPayloadSchema,
  status: z.enum(["pending", "applied", "dismissed"]),
  fromDevice: z.string(),
  createdAt: z.string(),
  handledAt: z.string().nullable(),
});
export type SyncCommand = z.infer<typeof SyncCommandSchema>;

export const CreateSyncCommandRequestSchema = z.object({
  targetDeviceId: z.string().max(100).nullable().optional(),
  kind: SyncCommandKindSchema,
  payload: SyncCommandPayloadSchema,
  fromDevice: z.string().trim().min(1).max(120).default("Web / Phone"),
});
export type CreateSyncCommandRequest = z.input<typeof CreateSyncCommandRequestSchema>;

export const UpdateSyncCommandRequestSchema = z.object({
  status: z.enum(["applied", "dismissed"]),
});
export type UpdateSyncCommandRequest = z.infer<typeof UpdateSyncCommandRequestSchema>;

export const PairCodeResponseSchema = z.object({
  code: z.string(),
  expiresAt: z.string(),
  companionPath: z.string(),
});
export type PairCodeResponse = z.infer<typeof PairCodeResponseSchema>;

export const PairDeviceRequestSchema = z.object({
  code: z.string().trim().min(4).max(32),
  device: DeviceInfoSchema,
});
export type PairDeviceRequest = z.infer<typeof PairDeviceRequestSchema>;

export const DeviceSyncStateResponseSchema = z.object({
  devices: z.array(SyncedDeviceSchema),
  commands: z.array(SyncCommandSchema),
});
export type DeviceSyncStateResponse = z.infer<typeof DeviceSyncStateResponseSchema>;

export * from "./common";
export * from "./account";
export * from "./documents";
export * from "./pictures";
export * from "./lab";
export * from "./browser";
export * from "./completion";
export * from "./github";
export * from "./meetings";
