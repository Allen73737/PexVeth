import {
  ProviderError,
  classifyHttpStatus,
  type ChatRequest,
  type ChatResult,
  type ChatStreamEvent,
  type EmbeddingRequest,
  type EmbeddingResult,
  type HealthStatus,
  type ModelDescriptor,
  type ProviderAdapter,
  type ProviderErrorKind,
  type ProviderId,
  type ProviderLocality,
} from "@pexveth/provider-contracts";
import type { ChatMessage, ModelCapability, TokenUsage } from "@pexveth/shared-schemas";
import { parseRetryAfter } from "@pexveth/shared-utils";
import { readSseData } from "./sse";
import { extractThinkBlocks, ThinkStreamParser } from "./think-parser";

/**
 * How we decide `freeTier` for a provider's models. Never guess: "none" is the safe default,
 * and a model counts as free only when the provider documents or reports it.
 */
export type FreeTierPolicy =
  /** Provider's free plan covers every model (rate-limited), e.g. Groq. */
  | "all"
  /** Runs on the user's own hardware. */
  | "local"
  /** Use per-model pricing from the /models response (OpenRouter: prompt and completion "0"). */
  | "pricing_field"
  | "none";

export interface OpenAICompatibleOptions {
  id: ProviderId;
  displayName: string;
  locality: ProviderLocality;
  /** Base URL including the version prefix, e.g. https://api.groq.com/openai/v1 */
  baseUrl: string;
  /** Sent as a Bearer token. Never logged and never included in errors. */
  apiKey?: string;
  extraHeaders?: Record<string, string>;
  freeTier: FreeTierPolicy;
  /** Time allowed until response headers arrive. Streams then run until done or aborted. */
  requestTimeoutMs?: number;
  /** Limits the catalog to models usable for chat (providers also list embedding/audio models). */
  isChatModel?: (id: string) => boolean;
  fetch?: typeof fetch;
}

interface WireModel {
  id: string;
  name?: string;
  context_length?: number;
  context_window?: number;
  top_provider?: { max_completion_tokens?: number | null };
  pricing?: { prompt?: string | number; completion?: string | number };
  architecture?: { input_modalities?: string[] };
}

interface WireUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
}

const EMBEDDING = /(embed|\bbge-|minilm|\be5-|\bgte-)/i;
const NON_CHAT = /(embed|\bbge-|minilm|\be5-|\bgte-|whisper|tts|guard|moderation|rerank|transcri|speech|dall-e|image-gen|stable-diffusion|flux)/i;

const toCount = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : null);

function usageFrom(u: WireUsage | undefined): TokenUsage {
  return { inputTokens: toCount(u?.prompt_tokens), outputTokens: toCount(u?.completion_tokens), source: "provider_reported" };
}

function finishFrom(reason: unknown): ChatResult["finishReason"] {
  return reason === "stop" || reason === "length" || reason === "content_filter" || reason === "tool_calls" ? reason : "unknown";
}

function wireMessages(messages: ChatMessage[]) {
  return messages.map((m) => ({
    role: m.role,
    content:
      typeof m.content === "string"
        ? m.content
        : m.content.map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: p.url } })),
    ...(m.name ? { name: m.name } : {}),
    ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
    ...(m.toolCalls?.length
      ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) }
      : {}),
  })).map((m) => ("tool_calls" in m && m.content === "" ? { ...m, content: null } : m));
}

function wireTools(request: ChatRequest) {
  if (!request.tools?.length) return {};
  const choice = request.toolChoice;
  return {
    tools: request.tools.map((t) => ({
      type: "function",
      function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: t.parameters ?? { type: "object", properties: {} } },
    })),
    ...(choice ? { tool_choice: typeof choice === "string" ? choice : { type: "function", function: { name: choice.name } } } : {}),
  };
}

interface WireToolCall {
  id?: string;
  index?: number;
  function?: { name?: string; arguments?: string };
}

export class OpenAICompatibleAdapter implements ProviderAdapter {
  readonly id: ProviderId;
  readonly locality: ProviderLocality;
  readonly displayName: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: OpenAICompatibleOptions) {
    this.id = options.id;
    this.locality = options.locality;
    this.displayName = options.displayName;
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.requestTimeoutMs ?? (options.locality === "local" ? 120_000 : 60_000);
  }

  private async wireModels(signal?: AbortSignal): Promise<WireModel[]> {
    const res = await this.send("GET", "/models", undefined, signal);
    const body = (await res.json()) as { data?: WireModel[]; models?: WireModel[] };
    return (body.data ?? body.models ?? []).filter((m) => typeof m.id === "string");
  }

  async listModels(signal?: AbortSignal): Promise<ModelDescriptor[]> {
    const isChat = this.options.isChatModel ?? ((id: string) => !NON_CHAT.test(id));
    return (await this.wireModels(signal)).filter((m) => isChat(m.id)).map((m) => this.describe(m));
  }

  async listEmbeddingModels(signal?: AbortSignal): Promise<ModelDescriptor[]> {
    return (await this.wireModels(signal))
      .filter((m) => EMBEDDING.test(m.id) && !/rerank/i.test(m.id))
      .map((m) => ({ ...this.describe(m), capabilities: new Set<ModelCapability>(["embeddings"]) }));
  }

  async embed(request: EmbeddingRequest): Promise<EmbeddingResult> {
    const payload = { model: request.providerModelId, input: request.input, encoding_format: "float", ...(request.dimensions ? { dimensions: request.dimensions } : {}) };
    const res = await this.send("POST", "/embeddings", payload, request.signal, request.requestId);
    const body = (await res.json().catch(() => null)) as { data?: { index?: number; embedding?: unknown }[]; usage?: WireUsage } | null;
    const vectors: number[][] = [];
    for (const [i, d] of (body?.data ?? []).entries()) {
      if (Array.isArray(d.embedding) && d.embedding.every((n) => typeof n === "number")) vectors[d.index ?? i] = d.embedding as number[];
    }
    // A missing vector would silently pair the rest with the wrong text.
    if (vectors.length !== request.input.length || Object.keys(vectors).length !== request.input.length) {
      throw this.error("unknown", `${this.displayName} did not return a vector for every input`);
    }
    return { vectors, inputTokens: toCount(body?.usage?.prompt_tokens) };
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const res = await this.send("POST", "/chat/completions", this.body(request, false), request.signal, request.requestId);
    const body = (await res.json().catch(() => null)) as {
      id?: string;
      choices?: { message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: WireToolCall[] }; finish_reason?: string }[];
      usage?: WireUsage;
    } | null;
    const choice = body?.choices?.[0];
    if (!body || !choice) throw this.error("unknown", "Provider returned no completion");
    const toolCalls = (choice.message?.tool_calls ?? [])
      .filter((c) => c.id && c.function?.name)
      .map((c) => ({ id: c.id!, name: c.function!.name!, arguments: c.function?.arguments ?? "" }));
    const rawContent = choice.message?.content ?? "";
    const parsed = extractThinkBlocks(rawContent);
    const reasoning = (choice.message?.reasoning_content ?? choice.message?.reasoning ?? parsed.reasoning).trim();
    return {
      text: parsed.content,
      ...(reasoning ? { reasoning } : {}),
      finishReason: finishFrom(choice.finish_reason),
      usage: usageFrom(body.usage),
      ...(body.id ? { providerResponseId: body.id } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
    };
  }

  async *chatStream(request: ChatRequest): AsyncIterable<ChatStreamEvent> {
    const res = await this.send("POST", "/chat/completions", this.body(request, true), request.signal, request.requestId);
    if (!res.body) throw this.error("unknown", "Provider returned an empty stream");

    let finishReason: ChatResult["finishReason"] = "unknown";
    let usage: TokenUsage = usageFrom(undefined);
    let responseId: string | undefined;
    let sawDone = false;
    const think = new ThinkStreamParser();
    try {
      for await (const data of readSseData(res.body, request.signal)) {
        if (data.trim() === "[DONE]") {
          sawDone = true;
          break;
        }
        let chunk: {
          id?: string;
          error?: { message?: string; code?: string | number };
          choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: WireToolCall[] }; finish_reason?: string | null }[];
          usage?: WireUsage | null;
        };
        try {
          chunk = JSON.parse(data);
        } catch {
          continue; // tolerate keep-alive noise
        }
        if (chunk.error) {
          // Mid-stream errors (OpenRouter and others) arrive as data events.
          throw this.error("server_error", chunk.error.message ?? "Provider stream failed", {
            providerCode: chunk.error.code === undefined ? undefined : String(chunk.error.code),
          });
        }
        responseId ??= chunk.id;
        const choice = chunk.choices?.[0];
        const reasoningText = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
        if (reasoningText) yield { type: "reasoning", text: reasoningText };
        const text = choice?.delta?.content;
        if (text) {
          for (const part of think.push(text)) yield { type: part.kind, text: part.text };
        }
        for (const [i, call] of (choice?.delta?.tool_calls ?? []).entries()) {
          yield {
            type: "tool_call",
            index: call.index ?? i,
            ...(call.id ? { id: call.id } : {}),
            ...(call.function?.name ? { name: call.function.name } : {}),
            ...(call.function?.arguments ? { argumentsDelta: call.function.arguments } : {}),
          };
        }
        if (choice?.finish_reason) finishReason = finishFrom(choice.finish_reason);
        if (chunk.usage) usage = usageFrom(chunk.usage);
      }
      for (const part of think.flush()) yield { type: part.kind, text: part.text };
    } catch (err) {
      throw this.normalise(err, request.signal);
    }
    if (request.signal?.aborted) throw this.error("cancelled", "Request cancelled");
    if (!sawDone && finishReason === "unknown") throw this.error("network", "Provider stream ended unexpectedly");
    yield { type: "done", finishReason, usage, ...(responseId ? { providerResponseId: responseId } : {}) };
  }

  async healthCheck(signal?: AbortSignal): Promise<HealthStatus> {
    const started = performance.now();
    try {
      await this.send("GET", "/models", undefined, signal, undefined, 8000);
      return { ok: true, latencyMs: Math.round(performance.now() - started), checkedAt: Date.now() };
    } catch (err) {
      const message = err instanceof ProviderError ? err.message : "Unreachable";
      return { ok: false, latencyMs: null, checkedAt: Date.now(), message };
    }
  }

  // ---------------------------------------------------------------------------

  private describe(m: WireModel): ModelDescriptor {
    const prompt = Number(m.pricing?.prompt);
    const completion = Number(m.pricing?.completion);
    const hasPricing = Number.isFinite(prompt) && Number.isFinite(completion);
    const policy = this.options.freeTier;
    const freeTier =
      policy === "all" || policy === "local" || (policy === "pricing_field" && hasPricing && prompt === 0 && completion === 0);
    const capabilities = new Set<ModelCapability>(["chat", "streaming"]);
    if (m.architecture?.input_modalities?.includes("image") || /vision|vl\b|-vl-|llava|scout|maverick/i.test(m.id)) {
      capabilities.add("vision");
    }
    if (/(^|[-/])(r1|qwq|reason|thinking|o1|o3|o4|qwen3|gemini-2\.5|claude-3\.7|claude-4|gpt-5)([-:]|$)/i.test(m.id)) {
      capabilities.add("reasoning");
    }
    return {
      provider: this.id,
      providerModelId: m.id,
      displayName: m.name?.trim() || m.id,
      capabilities,
      contextWindow: toCount(m.context_length ?? m.context_window),
      maxOutputTokens: toCount(m.top_provider?.max_completion_tokens),
      freeTier,
      pricing:
        policy === "local"
          ? { inputPerMTok: 0, outputPerMTok: 0 }
          : hasPricing
            ? { inputPerMTok: prompt * 1_000_000, outputPerMTok: completion * 1_000_000 }
            : null,
    };
  }

  private body(request: ChatRequest, stream: boolean) {
    return {
      model: request.providerModelId,
      messages: wireMessages(request.messages),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxOutputTokens !== undefined ? { max_tokens: request.maxOutputTokens } : {}),
      ...(request.reasoningEffort !== undefined ? { reasoning_effort: request.reasoningEffort } : {}),
      ...(request.responseFormat ? { response_format: request.responseFormat } : {}),
      ...wireTools(request),
    };
  }

  private async send(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    signal?: AbortSignal,
    requestId?: string,
    timeoutMs = this.timeoutMs,
  ): Promise<Response> {
    const streaming = (body as { stream?: boolean } | undefined)?.stream === true;
    const headers: Record<string, string> = {
      accept: streaming ? "text/event-stream" : "application/json",
      ...this.options.extraHeaders,
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.options.apiKey) headers.authorization = `Bearer ${this.options.apiKey}`;
    if (requestId) headers["x-request-id"] = requestId;

    // The timeout covers connection and response headers only; long streams are not cut off.
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.options.baseUrl.replace(/\/+$/, "")}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: combined,
      });
    } catch (err) {
      if (signal?.aborted) throw this.error("cancelled", "Request cancelled");
      if (timeout.signal.aborted) throw this.error("timeout", `${this.displayName} did not respond in time`);
      throw this.error(
        "network",
        this.locality === "local" ? `${this.displayName} is not running or not reachable` : `Cannot reach ${this.displayName}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw await this.httpError(res);
    return res;
  }

  private async httpError(res: Response): Promise<ProviderError> {
    let message = "";
    let providerCode: string | undefined;
    try {
      const body = (await res.json()) as { error?: { message?: string; code?: string | number; type?: string } | string; message?: string };
      if (typeof body.error === "string") message = body.error;
      else {
        message = body.error?.message ?? body.message ?? "";
        providerCode = body.error?.code !== undefined ? String(body.error.code) : body.error?.type;
      }
    } catch {
      // Non-JSON error page.
    }
    let kind: ProviderErrorKind = classifyHttpStatus(res.status);
    const lowered = `${message} ${providerCode ?? ""}`.toLowerCase();
    if (/context.length|context_length|maximum context|too many tokens|prompt is too long/.test(lowered)) kind = "context_length";
    else if (res.status === 429 && /quota|credits|insufficient|billing|daily limit|per day/.test(lowered)) kind = "quota_exhausted";
    else if (res.status === 402) kind = "quota_exhausted";
    else if (/model.*(not found|does not exist|decommissioned)|no endpoints found/.test(lowered)) kind = "not_found";
    else if (/content.?filter|safety|moderation/.test(lowered) && res.status === 400) kind = "content_filtered";

    const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
    // Provider messages can echo request content; keep them short and never include headers.
    const safe = message.replace(/\s+/g, " ").trim().slice(0, 300);
    return this.error(kind, safe ? `${this.displayName}: ${safe}` : `${this.displayName} returned HTTP ${res.status}`, {
      status: res.status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      ...(providerCode ? { providerCode } : {}),
    });
  }

  private normalise(err: unknown, signal?: AbortSignal): ProviderError {
    if (err instanceof ProviderError) return err;
    if (signal?.aborted) return this.error("cancelled", "Request cancelled");
    return this.error("network", `Connection to ${this.displayName} was interrupted`, { cause: err });
  }

  private error(kind: ProviderErrorKind, message: string, extra: Omit<ProviderError["details"], "provider"> = {}): ProviderError {
    return new ProviderError(kind, message, { provider: this.id, ...extra });
  }
}
