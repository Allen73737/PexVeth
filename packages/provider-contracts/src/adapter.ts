import type { ChatMessage, ModelCapability, TokenUsage, ToolCall, ToolChoice, ToolDefinition } from "@pexveth/shared-schemas";

export type ProviderId =
  | "groq"
  | "openrouter"
  | "nvidia"
  | "cloudflare"
  | "ollama"
  | "lmstudio"
  | "openai_compatible";

/** Where inference physically runs. Affects routing (local ≠ cloud reachability) and privacy labels. */
export type ProviderLocality = "cloud" | "local";

export interface ModelDescriptor {
  provider: ProviderId;
  /** The id the provider expects on the wire. */
  providerModelId: string;
  displayName: string;
  capabilities: ReadonlySet<ModelCapability>;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  /** true only when the provider documents the model as free for the configured account tier. */
  freeTier: boolean;
  /** USD per 1M tokens, when known. null means unknown, which is not the same as free. */
  pricing: { inputPerMTok: number; outputPerMTok: number } | null;
}

export interface ChatRequest {
  providerModelId: string;
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  /** Request JSON-only output. Adapters must throw invalid_request if unsupported. */
  responseFormat?: { type: "text" } | { type: "json_object" };
  /** Functions the model may call. Providers or models without tool support reject the request. */
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
  signal?: AbortSignal;
  /** Correlates provider calls with our request id in logs. */
  requestId: string;
}

export interface ChatResult {
  text: string;
  finishReason: "stop" | "length" | "content_filter" | "tool_calls" | "unknown";
  usage: TokenUsage;
  /** Provider's own response id, if returned. */
  providerResponseId?: string;
  /** Present when the model called tools (finishReason "tool_calls"). */
  toolCalls?: ToolCall[];
}

export type ChatStreamEvent =
  | { type: "delta"; text: string }
  /** A piece of a tool call. Pieces with the same `index` belong to one call; `arguments` arrive in fragments. */
  | { type: "tool_call"; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: "done"; finishReason: ChatResult["finishReason"]; usage: TokenUsage; providerResponseId?: string };

export interface EmbeddingRequest {
  providerModelId: string;
  input: string[];
  dimensions?: number;
  signal?: AbortSignal;
  requestId: string;
}

export interface EmbeddingResult {
  /** One vector per input, in the same order. */
  vectors: number[][];
  inputTokens: number | null;
}

export interface HealthStatus {
  ok: boolean;
  latencyMs: number | null;
  checkedAt: number;
  message?: string;
}

/**
 * The single contract every provider adapter implements.
 *
 * Invariants (verified by the contract test suite in backend/tests/providers):
 *  - All failures are thrown as ProviderError with a correct `kind`.
 *  - `chatStream` yields zero or more `delta` events followed by exactly one `done`.
 *  - Usage fields are null unless the provider reported them.
 *  - Aborting `signal` stops network activity and throws kind "cancelled".
 *  - Adapters never log secrets and never retry internally (the router owns retries).
 */
export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly locality: ProviderLocality;
  listModels(signal?: AbortSignal): Promise<ModelDescriptor[]>;
  chat(request: ChatRequest): Promise<ChatResult>;
  chatStream(request: ChatRequest): AsyncIterable<ChatStreamEvent>;
  healthCheck(signal?: AbortSignal): Promise<HealthStatus>;
  /** Models that turn text into vectors. They are kept out of `listModels`, which is for chat. */
  listEmbeddingModels(signal?: AbortSignal): Promise<ModelDescriptor[]>;
  embed(request: EmbeddingRequest): Promise<EmbeddingResult>;
}
