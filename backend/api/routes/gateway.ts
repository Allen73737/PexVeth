import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { API_PATHS, PicturePromptSchema, MODEL_ALIAS_PREFIX, REQUEST_ID_HEADER } from "@pexveth/api-contracts";
import { ProviderError } from "@pexveth/provider-contracts";
import { ReasoningEffortSchema, type TokenUsage } from "@pexveth/shared-schemas";
import { AppError } from "../../core/errors";
import type { ProviderRegistry } from "../../providers/registry";
import { formatModelRef, parseModelRef, SMART_PROFILE_MAP, type ChatRouter } from "../../providers/router";
import type { ModelAliasService } from "../../services/api-key-management/aliases";
import { GatewayResponseCache } from "../../services/api-key-management/cache";
import type { ImageService } from "../../services/images/service";
import { costMicros, type ApiKeyPrincipal, type ApiKeyService } from "../../services/api-key-management/service";

/**
 * OpenAI-compatible subset, authenticated with PexVeth API keys.
 *
 * Honoured: model, messages (string or text parts), stream, stream_options.include_usage,
 * temperature, max_tokens / max_completion_tokens. Rejected: tools, functions, n > 1, and
 * image parts (so callers are never silently given a degraded answer). Other fields are ignored.
 * See docs/API_DOCUMENTATION.md §Gateway.
 */
const TextPart = z.object({ type: z.literal("text"), text: z.string() });
const WireToolCall = z.object({
  id: z.string().min(1).max(200),
  type: z.literal("function").optional(),
  function: z.object({ name: z.string().min(1).max(64), arguments: z.string().max(200_000) }),
});
const WireTool = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "tool names use letters, digits, _ and - (max 64)"),
    description: z.string().max(4_000).optional(),
    parameters: z.record(z.string(), z.unknown()).optional(),
  }),
});
const ResponseFormatSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text") }),
  z.object({ type: z.literal("json_object") }),
  z.object({
    type: z.literal("json_schema"),
    json_schema: z.object({
      name: z.string().min(1).max(128),
      schema: z.record(z.string(), z.unknown()),
      strict: z.boolean().optional(),
    }),
  }),
]);

const GatewayRequestSchema = z
  .object({
    model: z.string().min(1).max(300),
    messages: z
      .array(
        z.object({
          role: z.enum(["system", "developer", "user", "assistant", "tool"]),
          // Assistant turns that only call tools may have null content.
          content: z.union([z.string(), z.array(TextPart).min(1), z.null()]).optional(),
          tool_calls: z.array(WireToolCall).max(64).optional(),
          tool_call_id: z.string().min(1).max(200).optional(),
        }),
      )
      .min(1)
      .max(500),
    stream: z.boolean().optional(),
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
    temperature: z.number().min(0).max(2).optional(),
    max_tokens: z.number().int().min(1).max(64_000).optional(),
    max_completion_tokens: z.number().int().min(1).max(64_000).optional(),
    reasoning_effort: ReasoningEffortSchema.optional(),
    response_format: ResponseFormatSchema.optional(),
    n: z.number().int().optional(),
    tools: z.array(WireTool).max(128).optional(),
    tool_choice: z
      .union([z.enum(["auto", "none", "required"]), z.object({ type: z.literal("function"), function: z.object({ name: z.string() }) })])
      .optional(),
    functions: z.unknown().optional(),
  })
  .passthrough();

const EMBEDDING_INPUTS_MAX = 2_048;
const EmbeddingRequestSchema = z.object({
  model: z.string().min(1).max(300),
  input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(EMBEDDING_INPUTS_MAX)]),
  dimensions: z.number().int().min(1).max(10_000).optional(),
  encoding_format: z.enum(["float", "base64"]).optional(),
});

const ImageRequestSchema = z.object({
  model: z.string().min(1).max(300),
  prompt: PicturePromptSchema,
  n: z.literal(1, "one picture per request").optional(),
  size: z.string().regex(/^(auto|\d{2,4}x\d{2,4})$/, "use WIDTHxHEIGHT").optional(),
  response_format: z.literal("b64_json", "only b64_json is available").optional(),
});

type OpenAIErrorType =
  | "invalid_request_error"
  | "authentication_error"
  | "permission_error"
  | "not_found_error"
  | "rate_limit_error"
  | "insufficient_quota"
  | "api_error";

function openAIError(reply: FastifyReply, status: number, type: OpenAIErrorType, message: string, code: string | null = null) {
  return reply.status(status).send({ error: { message, type, param: null, code } });
}

const AUTO = new Set(["auto", "pexveth/auto", "pexveth-auto"]);

export function registerGatewayRoutes(
  app: FastifyInstance,
  deps: { keys: ApiKeyService; registry: ProviderRegistry; router: ChatRouter; aliases: ModelAliasService; images: ImageService },
): void {
  const cache = new GatewayResponseCache();
  async function principal(request: FastifyRequest): Promise<ApiKeyPrincipal> {
    const header = request.headers.authorization;
    const match = typeof header === "string" ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!match?.[1]) throw new AppError("unauthenticated", "Missing API key. Send Authorization: Bearer pv_live_…");
    return deps.keys.authenticate(match[1]);
  }

  function sendAppError(reply: FastifyReply, err: AppError) {
    const type: OpenAIErrorType =
      err.code === "unauthenticated"
        ? "authentication_error"
        : err.code === "forbidden"
          ? "permission_error"
          : err.code === "not_found"
            ? "not_found_error"
            : err.code === "rate_limited"
              ? "rate_limit_error"
              : err.status >= 500
                ? "api_error"
                : "invalid_request_error";
    if (err.code === "rate_limited" && typeof err.details?.retryAfterSeconds === "number") {
      reply.header("retry-after", String(err.details.retryAfterSeconds));
    }
    return openAIError(reply, err.status, type, err.message, err.code);
  }

  /** Answers for the caller if the key has used up its monthly budget. */
  async function overBudget(who: ApiKeyPrincipal, reply: FastifyReply) {
    const budget = await deps.keys.overBudget(who);
    if (!budget.over) return null;
    return openAIError(
      reply,
      429,
      "insufficient_quota",
      `This API key has used its monthly budget ($${budget.spentUsd.toFixed(2)} of $${budget.budgetUsd?.toFixed(2)}). It resets on the 1st (UTC), or raise the budget in PexVeth.`,
      "budget_exceeded",
    );
  }

  app.get(API_PATHS.gatewayModels, async (request, reply) => {
    let who: ApiKeyPrincipal;
    try {
      who = await principal(request);
    } catch (err) {
      if (err instanceof AppError) return sendAppError(reply, err);
      throw err;
    }
    const catalog = await deps.registry.catalog();
    const data = [...catalog.flatMap(({ models }) => models), ...(await deps.registry.embeddingModels())]
      .filter((m) => (who.allowPaid || m.freeTier) && (!who.allowedModels || who.allowedModels.includes(formatModelRef(m))))
      .map((m) => ({ id: formatModelRef(m), object: "model", created: 0, owned_by: m.provider }));
    const aliases = (await deps.aliases.list(who.ownerId))
      .map((a) => `${MODEL_ALIAS_PREFIX}${a.name}`)
      .filter((ref) => !who.allowedModels || who.allowedModels.includes(ref))
      .map((id) => ({ id, object: "model", created: 0, owned_by: "pexveth-alias" }));
    return { object: "list", data: [{ id: "pexveth/auto", object: "model", created: 0, owned_by: "pexveth" }, ...aliases, ...data] };
  });

  /**
   * Text to vectors. The model must be named: vectors from different models can't be compared, so
   * there is no "auto" and no fallback.
   */
  app.post(API_PATHS.gatewayEmbeddings, { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const started = performance.now();
    let who: ApiKeyPrincipal;
    try {
      who = await principal(request);
    } catch (err) {
      if (err instanceof AppError) return sendAppError(reply, err);
      throw err;
    }
    const stop = await overBudget(who, reply);
    if (stop) return stop;
    const parsed = EmbeddingRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return openAIError(reply, 400, "invalid_request_error", `Invalid request: ${issue?.path.join(".") || "body"} ${issue?.message ?? ""}`.trim());
    }
    const { model: ref, input, dimensions, encoding_format } = parsed.data;
    if (who.allowedModels && !who.allowedModels.includes(ref)) {
      return openAIError(reply, 403, "permission_error", "This API key is not allowed to use that model.", "model_not_allowed");
    }
    const model = (await deps.registry.embeddingModels()).find((m) => formatModelRef(m) === ref);
    const entry = model && deps.registry.get(model.provider);
    if (!model || !entry) {
      return openAIError(reply, 404, "not_found_error", `No embedding model named ${ref}. Embeddings need an exact model from /models; "auto" is not available.`, "model_not_found");
    }
    if (!model.freeTier && !who.allowPaid) {
      return openAIError(reply, 403, "permission_error", "That model costs money, and this API key does not allow paid models.", "model_not_allowed");
    }
    const abort = new AbortController();
    reply.raw.on("close", () => abort.abort());
    const record = (statusCode: number, errorCode: string | null, inputTokens: number | null) =>
      deps.keys
        .recordRequest({
          id: request.id,
          ownerId: who.ownerId,
          apiKeyId: who.keyId,
          endpoint: API_PATHS.gatewayEmbeddings,
          requestedModel: ref,
          resolvedModel: ref,
          provider: model.provider,
          statusCode,
          errorCode,
          streamed: false,
          inputTokens,
          outputTokens: inputTokens === null ? null : 0,
          usageSource: inputTokens === null ? null : "provider_reported",
          costMicros: statusCode < 400 && inputTokens !== null ? costMicros(model, { inputTokens, outputTokens: 0 }) : null,
          latencyMs: Math.round(performance.now() - started),
        })
        .catch((err: unknown) => request.log.error({ err }, "failed to record gateway request"));
    try {
      const result = await entry.adapter.embed({
        providerModelId: model.providerModelId,
        input: typeof input === "string" ? [input] : input,
        ...(dimensions ? { dimensions } : {}),
        requestId: request.id,
        signal: abort.signal,
      });
      await record(200, null, result.inputTokens);
      return {
        object: "list",
        model: ref,
        data: result.vectors.map((v, index) => ({
          object: "embedding",
          index,
          // OpenAI SDKs ask for base64 by default.
          embedding: encoding_format === "base64" ? Buffer.from(new Float32Array(v).buffer).toString("base64") : v,
        })),
        ...(result.inputTokens === null ? {} : { usage: { prompt_tokens: result.inputTokens, total_tokens: result.inputTokens } }),
      };
    } catch (err) {
      const pe = err instanceof ProviderError ? err : null;
      if (!pe) request.log.error({ err }, "gateway embeddings failed");
      const status = pe?.kind === "rate_limited" ? 429 : pe?.kind === "context_length" || pe?.kind === "invalid_request" ? 400 : 502;
      await record(status, pe?.kind ?? "internal_error", null);
      return openAIError(reply, status, status === 429 ? "rate_limit_error" : status === 400 ? "invalid_request_error" : "api_error", pe?.message ?? "Upstream failure", pe?.kind ?? null);
    }
  });

  /** Text to a picture. The maker must be named; `size` picks square, wide or tall, whichever is nearest. */
  app.post(API_PATHS.gatewayImages, async (request, reply) => {
    const started = performance.now();
    let who: ApiKeyPrincipal;
    try {
      who = await principal(request);
    } catch (err) {
      if (err instanceof AppError) return sendAppError(reply, err);
      throw err;
    }
    const stop = await overBudget(who, reply);
    if (stop) return stop;
    const parsed = ImageRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return openAIError(reply, 400, "invalid_request_error", `Invalid request: ${issue?.path.join(".") || "body"} ${issue?.message ?? ""}`.trim());
    }
    const { model: ref, prompt, size } = parsed.data;
    if (who.allowedModels && !who.allowedModels.includes(ref)) {
      return openAIError(reply, 403, "permission_error", "This API key is not allowed to use that model.", "model_not_allowed");
    }
    const maker = (await deps.images.makers()).find((m) => m.id === ref);
    if (!maker) return openAIError(reply, 404, "not_found_error", `No picture maker named ${ref}. Name one exactly; "auto" is not available.`, "model_not_found");
    if (!maker.local && !who.allowPaid) {
      return openAIError(reply, 403, "permission_error", "That model can cost money, and this API key does not allow paid models.", "model_not_allowed");
    }
    const abort = new AbortController();
    reply.raw.on("close", () => abort.abort());
    const record = (statusCode: number, errorCode: string | null) =>
      deps.keys
        .recordRequest({
          id: request.id,
          ownerId: who.ownerId,
          apiKeyId: who.keyId,
          endpoint: API_PATHS.gatewayImages,
          requestedModel: ref,
          resolvedModel: ref,
          provider: ref.slice(0, ref.indexOf(":")),
          statusCode,
          errorCode,
          streamed: false,
          inputTokens: null,
          outputTokens: null,
          usageSource: null,
          // Pictures aren't priced per token and no price list is published to us, so the cost is unknown.
          costMicros: maker.local && statusCode < 400 ? 0 : null,
          latencyMs: Math.round(performance.now() - started),
        })
        .catch((err: unknown) => request.log.error({ err }, "failed to record gateway request"));
    const [w = 1, h = 1] = (size ?? "auto").split("x").map(Number);
    const ratio = Number.isFinite(w / h) ? w / h : 1;
    try {
      const { image } = await deps.images.make({ prompt, maker: ref, shape: ratio > 1.15 ? "wide" : ratio < 0.87 ? "tall" : "square", signal: abort.signal });
      await record(200, null);
      return { created: Math.floor(Date.now() / 1000), data: [{ b64_json: image.slice(image.indexOf(",") + 1) }] };
    } catch (err) {
      const known = err instanceof AppError ? err : null;
      if (!known && !abort.signal.aborted) request.log.error({ err }, "gateway image failed");
      await record(abort.signal.aborted ? 499 : 502, abort.signal.aborted ? "cancelled" : (known?.code ?? "internal_error"));
      return openAIError(reply, 502, "api_error", known?.message ?? "Upstream failure", known?.code ?? null);
    }
  });

  app.post(API_PATHS.gatewayChatCompletions, async (request, reply) => {
    const started = performance.now();
    let who: ApiKeyPrincipal;
    try {
      who = await principal(request);
    } catch (err) {
      if (err instanceof AppError) return sendAppError(reply, err);
      throw err;
    }

    const stop = await overBudget(who, reply);
    if (stop) return stop;

    const parsed = GatewayRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return openAIError(reply, 400, "invalid_request_error", `Invalid request: ${issue?.path.join(".") || "body"} ${issue?.message ?? ""}`.trim());
    }
    const body = parsed.data;
    if (body.functions !== undefined) {
      return openAIError(reply, 400, "invalid_request_error", "The legacy `functions` field is not supported; use `tools`.", "unsupported_parameter");
    }
    for (const [i, m] of body.messages.entries()) {
      if (m.role === "tool" && !m.tool_call_id) {
        return openAIError(reply, 400, "invalid_request_error", `Invalid request: messages.${i}.tool_call_id is required for tool messages`);
      }
      if (m.role !== "assistant" && (m.content === undefined || m.content === null)) {
        return openAIError(reply, 400, "invalid_request_error", `Invalid request: messages.${i}.content is required`);
      }
    }
    if (body.n !== undefined && body.n !== 1) {
      return openAIError(reply, 400, "invalid_request_error", "Only n=1 is supported.", "unsupported_parameter");
    }

    const auto = AUTO.has(body.model);
    const smartProfile = !auto && body.model in SMART_PROFILE_MAP ? body.model : null;
    let chain: string[] | undefined;
    if (!auto && body.model.startsWith(MODEL_ALIAS_PREFIX)) {
      const alias = await deps.aliases.find(who.ownerId, body.model.slice(MODEL_ALIAS_PREFIX.length));
      if (!alias) return openAIError(reply, 404, "not_found_error", `No model alias named ${body.model}.`, "model_not_found");
      // A key limited to specific models may use an alias it lists, or one made only of models it lists.
      const listed = (ref: string) => !who.allowedModels || who.allowedModels.includes(ref);
      if (!listed(body.model) && !alias.models.every(listed)) {
        return openAIError(reply, 403, "permission_error", "This API key is not allowed to use that alias.", "model_not_allowed");
      }
      chain = alias.models;
    } else if (!auto && !smartProfile && who.allowedModels && !who.allowedModels.includes(body.model)) {
      return openAIError(reply, 403, "permission_error", "This API key is not allowed to use that model.", "model_not_allowed");
    }
    const isSmart = auto || !!smartProfile;
    const text = (c: (typeof body.messages)[number]["content"]) =>
      typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => p.text).join("") : "";
    const messages = body.messages.map((m) => ({
      role: m.role === "developer" ? ("system" as const) : m.role,
      content: text(m.content),
      ...(m.tool_call_id ? { toolCallId: m.tool_call_id } : {}),
      ...(m.tool_calls?.length ? { toolCalls: m.tool_calls.map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })) } : {}),
    }));
    const tools = body.tools?.map((t) => ({
      name: t.function.name,
      ...(t.function.description ? { description: t.function.description } : {}),
      ...(t.function.parameters ? { parameters: t.function.parameters } : {}),
    }));
    const toolChoice = body.tool_choice === undefined ? undefined : typeof body.tool_choice === "string" ? body.tool_choice : { name: body.tool_choice.function.name };
    const route = {
      model: chain ? "auto" : auto ? "auto" : body.model,
      messages,
      allowPaid: who.allowPaid,
      // Explicit model ids are honoured exactly; "auto", smart profiles and aliases may move between models.
      allowFallback: isSmart || !!chain,
      ...(chain ? { chain } : {}),
      requestId: request.id,
      ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
      ...((body.max_completion_tokens ?? body.max_tokens) !== undefined
        ? { maxOutputTokens: body.max_completion_tokens ?? body.max_tokens }
        : {}),
      ...(body.reasoning_effort !== undefined ? { reasoningEffort: body.reasoning_effort } : {}),
      ...(body.response_format !== undefined ? { responseFormat: body.response_format } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(toolChoice ? { toolChoice } : {}),
    };

    const record = async (fields: { statusCode: number; errorCode?: string | null; resolvedModel?: string | null; usage?: TokenUsage | null }) => {
      const ref = fields.resolvedModel ? parseModelRef(fields.resolvedModel) : null;
      const model = ref && fields.statusCode < 400 ? await deps.registry.findModel(ref.provider, ref.modelId).catch(() => undefined) : undefined;
      return deps.keys
        .recordRequest({
          id: request.id,
          ownerId: who.ownerId,
          apiKeyId: who.keyId,
          endpoint: API_PATHS.gatewayChatCompletions,
          requestedModel: body.model,
          resolvedModel: fields.resolvedModel ?? null,
          provider: fields.resolvedModel?.split(":")[0] ?? null,
          statusCode: fields.statusCode,
          errorCode: fields.errorCode ?? null,
          streamed: body.stream === true,
          inputTokens: fields.usage?.inputTokens ?? null,
          outputTokens: fields.usage?.outputTokens ?? null,
          usageSource: fields.usage?.source ?? null,
          costMicros: fields.statusCode < 400 ? costMicros(model, fields.usage) : null,
          latencyMs: Math.round(performance.now() - started),
        })
        .catch((err: unknown) => request.log.error({ err }, "failed to record gateway request"));
    };

    try {
      // Restrict smart profiles / "auto" to the key's allow-list by checking candidates up front.
      const candidates = await deps.router.candidates(route);
      if (isSmart && who.allowedModels && !candidates.some((c) => who.allowedModels?.includes(formatModelRef(c)))) {
        await record({ statusCode: 403, errorCode: "model_not_allowed" });
        return openAIError(reply, 403, "permission_error", "No model allowed for this API key is available.", "model_not_allowed");
      }
    } catch (err) {
      if (err instanceof ProviderError) {
        await record({ statusCode: 404, errorCode: err.kind });
        return openAIError(reply, 404, "not_found_error", err.message, "model_not_found");
      }
      throw err;
    }

    const wantCache = !body.stream && (request.headers["x-pexveth-cache"] === "true" || request.headers["x-pexveth-cache"] === "1");
    const cacheKey = wantCache
      ? GatewayResponseCache.keyFor({
          ownerId: who.ownerId,
          model: body.model,
          messages,
          temperature: body.temperature ?? null,
          maxOutputTokens: route.maxOutputTokens ?? null,
          responseFormat: body.response_format ?? null,
          reasoningEffort: body.reasoning_effort ?? null,
          tools: tools ?? null,
          toolChoice: toolChoice ?? null,
        })
      : null;

    if (cacheKey) {
      const hit = cache.get(cacheKey);
      if (hit) {
        await record({ statusCode: 200, resolvedModel: hit.resolvedModel, usage: { inputTokens: 0, outputTokens: 0, source: "provider_reported" } });
        reply.header("x-pexveth-model", hit.resolvedModel);
        reply.header("x-pexveth-cache", "HIT");
        return { ...hit.body, id: `chatcmpl-${request.id}`, created: Math.floor(Date.now() / 1000) };
      }
    }

    const id = `chatcmpl-${request.id}`;
    const created = Math.floor(Date.now() / 1000);
    const abort = new AbortController();
    request.raw.on("close", () => {
      if (!reply.raw.writableEnded) abort.abort();
    });

    if (!body.stream) {
      let text = "";
      let reasoning = "";
      let resolved: string | null = null;
      let usage: TokenUsage | null = null;
      let finish = "stop";
      const calls = new Map<number, { id: string; name: string; arguments: string }>();
      try {
        for await (const e of deps.router.stream({ ...route, signal: abort.signal })) {
          if (e.type === "route") {
            resolved = e.model;
            text = "";
            reasoning = "";
          } else if (e.type === "reasoning") reasoning += e.text;
          else if (e.type === "delta") text += e.text;
          else if (e.type === "tool_call") {
            const c = calls.get(e.index) ?? { id: "", name: "", arguments: "" };
            if (e.id) c.id = e.id;
            if (e.name) c.name += e.name;
            if (e.argumentsDelta) c.arguments += e.argumentsDelta;
            calls.set(e.index, c);
          } else if (e.type === "done") {
            usage = e.usage;
            finish = e.finishReason === "unknown" ? "stop" : e.finishReason;
          }
        }
      } catch (err) {
        const pe = err instanceof ProviderError ? err : null;
        const status = pe?.kind === "rate_limited" ? 429 : pe?.kind === "context_length" || pe?.kind === "invalid_request" ? 400 : 502;
        await record({ statusCode: status, errorCode: pe?.kind ?? "internal_error", resolvedModel: resolved });
        if (!pe) request.log.error({ err }, "gateway request failed");
        return openAIError(reply, status, status === 429 ? "rate_limit_error" : status === 400 ? "invalid_request_error" : "api_error", pe?.message ?? "Upstream failure", pe?.kind ?? null);
      }
      await record({ statusCode: 200, resolvedModel: resolved, usage });
      reply.header("x-pexveth-model", resolved ?? "");
      if (cacheKey) reply.header("x-pexveth-cache", "MISS");
      const responseBody = {
        id,
        object: "chat.completion",
        created,
        model: resolved ?? body.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: calls.size && !text ? null : text,
              ...(reasoning ? { reasoning_content: reasoning } : {}),
              ...(calls.size
                ? {
                    tool_calls: [...calls.entries()]
                      .sort(([a], [b]) => a - b)
                      .map(([, c]) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
                  }
                : {}),
            },
            finish_reason: finish,
          },
        ],
        ...(usage?.inputTokens != null && usage.outputTokens != null
          ? { usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens } }
          : {}),
      };
      if (cacheKey && resolved) cache.set(cacheKey, { resolvedModel: resolved, body: responseBody });
      return responseBody;
    }

    // Streaming, in OpenAI's chunk format.
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>),
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      [REQUEST_ID_HEADER]: request.id,
    });
    const write = (obj: unknown) => !raw.writableEnded && raw.write(`data: ${JSON.stringify(obj)}\n\n`);
    let resolved: string | null = null;
    let usage: TokenUsage | null = null;
    let first = true;
    try {
      for await (const e of deps.router.stream({ ...route, signal: abort.signal })) {
        const model = resolved ?? body.model;
        if (e.type === "route") resolved = e.model;
        else if (e.type === "reasoning") {
          write({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: first ? { role: "assistant", reasoning_content: e.text } : { reasoning_content: e.text }, finish_reason: null }] });
          first = false;
        } else if (e.type === "delta") {
          write({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: first ? { role: "assistant", content: e.text } : { content: e.text }, finish_reason: null }] });
          first = false;
        } else if (e.type === "tool_call") {
          const call = {
            index: e.index,
            ...(e.id ? { id: e.id, type: "function" } : {}),
            function: { ...(e.name ? { name: e.name } : {}), ...(e.argumentsDelta ? { arguments: e.argumentsDelta } : {}) },
          };
          write({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: first ? { role: "assistant", content: null, tool_calls: [call] } : { tool_calls: [call] }, finish_reason: null }] });
          first = false;
        } else if (e.type === "done") {
          usage = e.usage;
          write({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: e.finishReason === "unknown" ? "stop" : e.finishReason }] });
          if (body.stream_options?.include_usage && usage.inputTokens != null && usage.outputTokens != null) {
            write({ id, object: "chat.completion.chunk", created, model, choices: [], usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens } });
          }
        }
      }
      raw.write("data: [DONE]\n\n");
      await record({ statusCode: 200, resolvedModel: resolved, usage });
    } catch (err) {
      const pe = err instanceof ProviderError ? err : null;
      if (!abort.signal.aborted) {
        write({ error: { message: pe?.message ?? "Upstream failure", type: "api_error", code: pe?.kind ?? null } });
      }
      await record({ statusCode: abort.signal.aborted ? 499 : 502, errorCode: abort.signal.aborted ? "cancelled" : (pe?.kind ?? "internal_error"), resolvedModel: resolved });
    } finally {
      if (!raw.writableEnded) raw.end();
    }
  });
}
