import type { FastifyInstance } from "fastify";
import { API_PATHS, ChatStreamRequestSchema, CompleteCodeRequestSchema, type ModelListResponse, type ProviderListResponse, type RouterMetric } from "@pexveth/api-contracts";
import { ProviderError } from "@pexveth/provider-contracts";
import type { AuthService } from "../../auth/service";
import { AppError } from "../../core/errors";
import type { ProviderRegistry } from "../../providers/registry";
import { formatModelRef, type ChatRouter, type RouteRequest } from "../../providers/router";
import type { CodeCompleter } from "../../services/ai-router/complete";
import { streamChatToSse } from "../chat-stream";
import { parseBody, requireAuth } from "./auth";

export function registerAiRoutes(
  app: FastifyInstance,
  deps: { auth: AuthService; registry: ProviderRegistry; router: ChatRouter; completer: CodeCompleter },
): void {
  const guard = { preHandler: requireAuth(deps.auth) };

  app.get(API_PATHS.providers, guard, async (request): Promise<ProviderListResponse> => {
    const refresh = (request.query as { refresh?: string }).refresh === "true";
    const catalog = await deps.registry.catalog({ refresh });
    return {
      providers: catalog.map(({ provider, models, health }) => ({
        id: provider.id,
        displayName: provider.displayName,
        locality: provider.locality,
        status: health.ok ? "ok" : "unavailable",
        message: health.message ?? null,
        latencyMs: health.latencyMs,
        modelCount: models.length,
        circuit: deps.router.breakerState(provider.id),
      })),
    };
  });

  app.get(API_PATHS.models, guard, async (): Promise<ModelListResponse> => {
    const catalog = await deps.registry.catalog();
    return {
      models: catalog.flatMap(({ provider, models }) =>
        models.map((m) => ({
          ref: formatModelRef(m),
          provider: m.provider,
          providerName: provider.displayName,
          locality: provider.locality,
          providerModelId: m.providerModelId,
          displayName: m.displayName,
          capabilities: [...m.capabilities],
          contextWindow: m.contextWindow,
          freeTier: m.freeTier,
          pricing: m.pricing,
        })),
      ),
    };
  });

  /** Models for search by meaning, labelled like chat models. */
  app.get(API_PATHS.embeddingModels, guard, async () => {
    const names = new Map(deps.registry.list().map((p) => [p.id, p]));
    return {
      models: (await deps.registry.embeddingModels()).map((m) => ({
        ref: formatModelRef(m),
        displayName: m.displayName,
        locality: names.get(m.provider)?.locality ?? "cloud",
        freeTier: m.freeTier,
        providerName: names.get(m.provider)?.displayName ?? m.provider,
      })),
    };
  });

  app.get(API_PATHS.routerMetrics, guard, async (): Promise<{ metrics: RouterMetric[] }> => ({
    metrics: deps.router.metrics(),
  }));

  app.post(API_PATHS.completeCode, guard, async (request, reply) => {
    const body = parseBody(CompleteCodeRequestSchema, request.body);
    const abort = new AbortController();
    reply.raw.on("close", () => abort.abort());
    try {
      return await deps.completer.complete(body, request.id, abort.signal);
    } catch (err) {
      if (err instanceof ProviderError) throw new AppError(err.kind === "rate_limited" ? "rate_limited" : err.kind === "not_found" || err.kind === "invalid_request" ? "not_found" : "upstream_error", err.message);
      throw err;
    }
  });

  app.post(API_PATHS.chatStream, guard, async (request, reply) => {
    const body = parseBody(ChatStreamRequestSchema, request.body);
    await assertRoutable(deps.router, body);
    await streamChatToSse(request, reply, deps.router, {
      model: body.model,
      messages: body.messages,
      allowPaid: body.allowPaid,
      allowFallback: body.allowFallback,
      ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
      ...(body.maxOutputTokens !== undefined ? { maxOutputTokens: body.maxOutputTokens } : {}),
      ...(body.reasoningEffort !== undefined ? { reasoningEffort: body.reasoningEffort } : {}),
    });
  });
}

/** Validate routing before committing to a stream, so bad input gets a normal error response. */
export async function assertRoutable(
  router: ChatRouter,
  req: Pick<RouteRequest, "model" | "allowPaid" | "allowFallback" | "requireCapability">,
): Promise<void> {
  try {
    await router.candidates(req);
  } catch (err) {
    if (err instanceof ProviderError) {
      throw new AppError(err.kind === "invalid_request" ? "validation_failed" : "not_found", err.message);
    }
    throw err;
  }
}
