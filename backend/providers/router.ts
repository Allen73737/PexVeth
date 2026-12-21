import { ProviderError, type ChatStreamEvent, type ModelDescriptor, type ProviderId, type ResponseFormat } from "@pexveth/provider-contracts";
import type { ChatMessage, ModelCapability, ReasoningEffort, ToolChoice, ToolDefinition } from "@pexveth/shared-schemas";
import { backoffDelay } from "@pexveth/shared-utils";
import type { ProviderRegistry } from "./registry";

export type SmartProfile = "auto" | "fast" | "smart" | "code" | "reasoning" | "vision";

export const SMART_PROFILE_MAP: Record<string, SmartProfile> = {
  auto: "auto",
  "pexveth/auto": "auto",
  "pexveth-auto": "auto",
  "pexveth-fast": "fast",
  "pexveth-smart": "smart",
  "pexveth-code": "code",
  "pexveth-reasoning": "reasoning",
  "pexveth-vision": "vision",
};

/** `"<provider>:<providerModelId>"`. Model ids may contain ":" and "/", provider ids never do. */
export type ModelRef = string;

export function parseModelRef(ref: string): { provider: ProviderId; modelId: string } | null {
  const i = ref.indexOf(":");
  if (i <= 0 || i === ref.length - 1) return null;
  return { provider: ref.slice(0, i) as ProviderId, modelId: ref.slice(i + 1) };
}

export const formatModelRef = (m: Pick<ModelDescriptor, "provider" | "providerModelId">): ModelRef =>
  `${m.provider}:${m.providerModelId}`;

export interface RouteRequest {
  /** A specific model ref, "auto", or a smart routing profile (e.g. "pexveth/fast"). */
  model: ModelRef | "auto";
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  reasoningEffort?: ReasoningEffort;
  responseFormat?: ResponseFormat;
  tools?: ToolDefinition[];
  toolChoice?: ToolChoice;
  /** Only models with this capability (e.g. "vision" when the conversation contains images). */
  requireCapability?: ModelCapability;
  /** An explicit, ordered chain to try (a model alias). Replaces automatic ranking. */
  chain?: ModelRef[];
  /** Fallback to models not documented as free requires explicit consent. Never inferred. */
  allowPaid: boolean;
  /** Try other models when the chosen one fails with a fallback-eligible error. */
  allowFallback: boolean;
  requestId: string;
  signal?: AbortSignal;
}

export type RoutedEvent =
  | { type: "route"; model: ModelRef; provider: ProviderId; displayName: string; attempt: number; reason: "selected" | "fallback" }
  | { type: "retry"; model: ModelRef; attempt: number; delayMs: number; error: string }
  | ChatStreamEvent;

interface BreakerState {
  failures: number;
  openUntil: number;
}

interface ModelTelemetry {
  provider: ProviderId;
  successes: number;
  failures: number;
  avgLatencyMs: number | null;
  avgTtftMs: number | null;
  lastLatencyMs: number | null;
  lastErrorAt: number | null;
}

export interface RouterMetricSnapshot {
  model: ModelRef;
  provider: ProviderId;
  successes: number;
  failures: number;
  avgLatencyMs: number | null;
  avgTtftMs: number | null;
  lastLatencyMs: number | null;
  lastErrorAt: string | null;
}

const EWMA_ALPHA = 0.3;
const ewma = (prev: number | null, sample: number) => (prev === null ? sample : prev * (1 - EWMA_ALPHA) + sample * EWMA_ALPHA);

export interface RouterOptions {
  maxRetries?: number;
  maxFallbacks?: number;
  breakerThreshold?: number;
  breakerCooldownMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new ProviderError("cancelled", "Request cancelled", { provider: "router" }));
      },
      { once: true },
    );
  });

/** Preference for "auto" and smart routing profiles (`fast`, `smart`, `code`, `reasoning`, `vision`), informed by live telemetry. */
function rankForProfile(
  models: ModelDescriptor[],
  locality: (p: ProviderId) => "local" | "cloud",
  profile: SmartProfile,
  telemetry?: ReadonlyMap<ModelRef, ModelTelemetry>,
): ModelDescriptor[] {
  const tierScore = (m: ModelDescriptor) => (locality(m.provider) === "local" ? 0 : m.freeTier ? 1 : 2);
  const id = (m: ModelDescriptor) => `${m.provider}:${m.providerModelId}`.toLowerCase();
  const stat = (m: ModelDescriptor) => telemetry?.get(formatModelRef(m));
  /** Small penalty for models with a poor recent failure rate (only after 2+ observations). */
  const reliabilityPenalty = (m: ModelDescriptor) => {
    const st = stat(m);
    if (!st) return 0;
    const total = st.successes + st.failures;
    if (total < 2) return 0;
    return Math.round((st.failures / total) * 6);
  };

  const profileScore = (m: ModelDescriptor): number => {
    const s = id(m);
    const st = stat(m);
    const pen = reliabilityPenalty(m);
    switch (profile) {
      case "fast": {
        let bonus = m.provider === "groq" ? -4 : 0;
        if (/\b(8b|7b|3b|4b|1b|mini|flash|haiku|instant|turbo|nano|lite)\b/i.test(s)) bonus -= 3;
        if (/\b(405b|235b|120b|70b|72b|opus)\b/i.test(s)) bonus += 3;
        // Real measured latency adjusts rank once observed: faster than 1s gets a boost, slower than 5s gets penalized.
        if (st?.avgTtftMs != null) bonus += st.avgTtftMs < 800 ? -2 : st.avgTtftMs > 4000 ? 2 : 0;
        else if (st?.avgLatencyMs != null) bonus += st.avgLatencyMs < 1500 ? -2 : st.avgLatencyMs > 6000 ? 2 : 0;
        return bonus + pen;
      }
      case "smart": {
        let bonus = 0;
        if (/\b(405b|235b|120b|70b|72b|pro|opus|sonnet|gpt-5|gpt-4\.1|o1|o3|r1)\b/i.test(s)) bonus -= 4;
        if (m.capabilities.has("reasoning")) bonus -= 1;
        return bonus + pen;
      }
      case "code": {
        let bonus = 0;
        if (/coder|codestral|devstral|starcoder|codellama/i.test(s)) bonus -= 5;
        else if (/deepseek|sonnet|opus|qwen|gpt-5|gpt-4/i.test(s)) bonus -= 2;
        return bonus + pen;
      }
      case "reasoning":
        return (m.capabilities.has("reasoning") ? -5 : 0) + pen;
      case "vision":
        return (m.capabilities.has("vision") ? -5 : 0) + pen;
      default:
        return pen;
    }
  };

  return [...models].sort((a, b) => {
    if (profile === "auto") {
      return (
        tierScore(a) - tierScore(b) ||
        reliabilityPenalty(a) - reliabilityPenalty(b) ||
        (b.contextWindow ?? 0) - (a.contextWindow ?? 0)
      );
    }
    return profileScore(a) - profileScore(b) || tierScore(a) - tierScore(b) || (b.contextWindow ?? 0) - (a.contextWindow ?? 0);
  });
}

/**
 * Chooses a model, streams from it, retries transient failures with jittered backoff, and falls
 * back to other models only before any output has been sent (a half-written answer is never
 * silently continued by a different model). Each provider has a circuit breaker.
 */
export class ChatRouter {
  private readonly breakers = new Map<ProviderId, BreakerState>();
  private readonly telemetry = new Map<ModelRef, ModelTelemetry>();
  private readonly maxRetries: number;
  private readonly maxFallbacks: number;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly sleep: NonNullable<RouterOptions["sleep"]>;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(
    private readonly registry: ProviderRegistry,
    options: RouterOptions = {},
  ) {
    this.maxRetries = options.maxRetries ?? 2;
    this.maxFallbacks = options.maxFallbacks ?? 3;
    this.threshold = options.breakerThreshold ?? 3;
    this.cooldownMs = options.breakerCooldownMs ?? 60_000;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  async candidates(req: Pick<RouteRequest, "model" | "allowPaid" | "allowFallback" | "requireCapability" | "chain">): Promise<ModelDescriptor[]> {
    const catalog = await this.registry.catalog();
    const all = catalog.filter((c) => c.health.ok).flatMap((c) => c.models);
    const locality = (p: ProviderId) => this.registry.get(p)?.locality ?? "cloud";
    const profile = SMART_PROFILE_MAP[req.model] ?? null;
    const effectiveCap = req.requireCapability ?? (profile === "vision" ? "vision" : undefined);
    const capable = (m: ModelDescriptor) => !effectiveCap || m.capabilities.has(effectiveCap);
    const allowed = (m: ModelDescriptor) => (req.allowPaid || m.freeTier) && capable(m);

    if (req.chain) {
      // Unavailable or not-allowed links are skipped; the rest are tried in the owner's order.
      const healthy = new Set(all);
      const resolved: ModelDescriptor[] = [];
      for (const ref of req.chain) {
        const parsed = parseModelRef(ref);
        const m = parsed ? await this.registry.findModel(parsed.provider, parsed.modelId) : undefined;
        if (m && healthy.has(m) && allowed(m)) resolved.push(m);
      }
      if (resolved.length === 0) {
        throw new ProviderError("not_found", "None of this alias's models are available to this key right now", { provider: "router" });
      }
      return resolved;
    }

    let primary: ModelDescriptor | undefined;
    if (!profile) {
      const ref = parseModelRef(req.model);
      if (!ref) throw new ProviderError("invalid_request", "Unknown model reference", { provider: "router" });
      primary = await this.registry.findModel(ref.provider, ref.modelId);
      if (!primary) {
        throw new ProviderError("not_found", "That model is not available right now", { provider: ref.provider });
      }
      if (!capable(primary)) {
        throw new ProviderError(
          "invalid_request",
          effectiveCap === "vision" ? "This model can't read images. Pick a model marked Vision, or use Auto." : `This model lacks ${effectiveCap} support.`,
          { provider: ref.provider },
        );
      }
      // An explicit choice is the user's consent for that model, paid or not.
      if (!req.allowFallback) return [primary];
    }

    const others = rankForProfile(all.filter((m) => m !== primary && allowed(m)), locality, profile ?? "auto", this.telemetry);
    const list = primary ? [primary, ...others] : others;
    if (list.length === 0) {
      throw new ProviderError(
        "not_found",
        effectiveCap === "vision"
          ? "No available model can read images. Add a provider with vision models, or remove the images."
          : req.allowPaid
            ? "No models are available. Configure a provider or start a local model server."
            : "No free models are available. Configure a provider, start a local model server, or allow paid models.",
        { provider: "router" },
      );
    }
    return list.slice(0, 1 + this.maxFallbacks);
  }

  async *stream(req: RouteRequest): AsyncGenerator<RoutedEvent> {
    const candidates = await this.candidates(req);
    let lastError: ProviderError | undefined;

    for (const [index, model] of candidates.entries()) {
      if (this.isOpen(model.provider)) {
        lastError = new ProviderError("overloaded", `${model.provider} is cooling down after repeated failures`, {
          provider: model.provider,
        });
        continue;
      }
      const entry = this.registry.get(model.provider);
      if (!entry) continue;
      const ref = formatModelRef(model);
      yield {
        type: "route",
        model: ref,
        provider: model.provider,
        displayName: model.displayName,
        attempt: index + 1,
        reason: index === 0 ? "selected" : "fallback",
      };

      for (let attempt = 0; ; attempt++) {
        let emitted = false;
        let ttftMs: number | null = null;
        const started = performance.now();
        try {
          for await (const event of entry.adapter.chatStream({
            providerModelId: model.providerModelId,
            messages: req.messages,
            requestId: req.requestId,
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
            ...(req.reasoningEffort !== undefined ? { reasoningEffort: req.reasoningEffort } : {}),
            ...(req.responseFormat ? { responseFormat: req.responseFormat } : {}),
            ...(req.tools?.length ? { tools: req.tools } : {}),
            ...(req.toolChoice ? { toolChoice: req.toolChoice } : {}),
            ...(req.signal ? { signal: req.signal } : {}),
          })) {
            if (event.type === "delta" || event.type === "tool_call" || event.type === "reasoning") {
              if (!emitted) ttftMs = Math.round(performance.now() - started);
              emitted = true;
            }
            yield event;
          }
          const totalMs = Math.round(performance.now() - started);
          this.recordSuccess(model.provider, ref, totalMs, ttftMs);
          return;
        } catch (err) {
          const error =
            err instanceof ProviderError ? err : new ProviderError("unknown", "Unexpected provider failure", { provider: model.provider, cause: err });
          if (error.kind === "cancelled" || req.signal?.aborted) throw error;
          this.recordFailure(model.provider, ref, error);
          lastError = error;
          // Output already reached the user: neither retry nor fall back.
          if (emitted) throw error;
          if (error.retryable && attempt < this.maxRetries && !this.isOpen(model.provider)) {
            const delayMs = Math.min(
              Math.max(error.details.retryAfterMs ?? 0, backoffDelay(attempt, { baseMs: 400, maxMs: 4000 }, this.random)),
              10_000,
            );
            yield { type: "retry", model: ref, attempt: attempt + 1, delayMs, error: error.message };
            await this.sleep(delayMs, req.signal);
            continue;
          }
          break;
        }
      }
      if (!req.allowFallback || !lastError?.fallbackEligible) break;
    }
    throw lastError ?? new ProviderError("unknown", "No model could handle the request", { provider: "router" });
  }

  breakerState(provider: ProviderId): "closed" | "open" {
    return this.isOpen(provider) ? "open" : "closed";
  }

  /** Live per-model latency and reliability telemetry observed since engine start. */
  metrics(): RouterMetricSnapshot[] {
    return [...this.telemetry.entries()]
      .map(([model, st]) => ({
        model,
        provider: st.provider,
        successes: st.successes,
        failures: st.failures,
        avgLatencyMs: st.avgLatencyMs === null ? null : Math.round(st.avgLatencyMs),
        avgTtftMs: st.avgTtftMs === null ? null : Math.round(st.avgTtftMs),
        lastLatencyMs: st.lastLatencyMs,
        lastErrorAt: st.lastErrorAt === null ? null : new Date(st.lastErrorAt).toISOString(),
      }))
      .sort((a, b) => b.successes + b.failures - (a.successes + a.failures));
  }

  private ensureStat(ref: ModelRef, provider: ProviderId): ModelTelemetry {
    let st = this.telemetry.get(ref);
    if (!st) {
      st = { provider, successes: 0, failures: 0, avgLatencyMs: null, avgTtftMs: null, lastLatencyMs: null, lastErrorAt: null };
      this.telemetry.set(ref, st);
    }
    return st;
  }

  private isOpen(provider: ProviderId): boolean {
    const b = this.breakers.get(provider);
    return !!b && b.openUntil > this.now();
  }

  private recordSuccess(provider: ProviderId, ref: ModelRef, totalMs: number, ttftMs: number | null): void {
    this.breakers.delete(provider);
    const st = this.ensureStat(ref, provider);
    st.successes += 1;
    st.lastLatencyMs = totalMs;
    st.avgLatencyMs = ewma(st.avgLatencyMs, totalMs);
    if (ttftMs !== null) st.avgTtftMs = ewma(st.avgTtftMs, ttftMs);
  }

  private recordFailure(provider: ProviderId, ref: ModelRef, error: ProviderError): void {
    const st = this.ensureStat(ref, provider);
    st.failures += 1;
    st.lastErrorAt = this.now();
    // Only provider-side health problems trip the breaker; bad requests do not.
    if (!error.retryable && error.kind !== "quota_exhausted") return;
    const b = this.breakers.get(provider) ?? { failures: 0, openUntil: 0 };
    b.failures += 1;
    if (error.kind === "quota_exhausted" || b.failures >= this.threshold) {
      b.openUntil = this.now() + (error.kind === "quota_exhausted" ? this.cooldownMs * 5 : this.cooldownMs);
      b.failures = 0;
    }
    this.breakers.set(provider, b);
  }
}
