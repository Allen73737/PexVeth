import type { HealthStatus, ModelDescriptor, ProviderAdapter, ProviderId, ProviderLocality } from "@pexveth/provider-contracts";
import type { Config } from "../core/config";
import { OpenAICompatibleAdapter } from "./openai-compatible";

export interface ProviderEntry {
  id: ProviderId;
  displayName: string;
  locality: ProviderLocality;
  adapter: ProviderAdapter;
}

/** Builds adapters only for providers that are configured. No key, no adapter: nothing is faked. */
export function providersFromConfig(config: Config, fetchImpl?: typeof fetch): ProviderEntry[] {
  const entries: ProviderEntry[] = [];
  const add = (adapter: OpenAICompatibleAdapter) =>
    entries.push({ id: adapter.id, displayName: adapter.displayName, locality: adapter.locality, adapter });
  const common = fetchImpl ? { fetch: fetchImpl } : {};

  if (config.GROQ_API_KEY) {
    add(
      new OpenAICompatibleAdapter({
        id: "groq",
        displayName: "Groq",
        locality: "cloud",
        baseUrl: "https://api.groq.com/openai/v1",
        apiKey: config.GROQ_API_KEY,
        freeTier: "all",
        ...common,
      }),
    );
  }
  if (config.OPENROUTER_API_KEY) {
    add(
      new OpenAICompatibleAdapter({
        id: "openrouter",
        displayName: "OpenRouter",
        locality: "cloud",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: config.OPENROUTER_API_KEY,
        extraHeaders: { "X-Title": "PexVeth" },
        freeTier: "pricing_field",
        ...common,
      }),
    );
  }
  if (config.NVIDIA_API_KEY) {
    add(
      new OpenAICompatibleAdapter({
        id: "nvidia",
        displayName: "NVIDIA NIM",
        locality: "cloud",
        baseUrl: "https://integrate.api.nvidia.com/v1",
        apiKey: config.NVIDIA_API_KEY,
        // NIM trial credits are finite and account-specific, so nothing is labelled free.
        freeTier: "none",
        ...common,
      }),
    );
  }
  if (config.CLOUDFLARE_ACCOUNT_ID && config.CLOUDFLARE_API_TOKEN) {
    add(
      new OpenAICompatibleAdapter({
        id: "cloudflare",
        displayName: "Cloudflare Workers AI",
        locality: "cloud",
        baseUrl: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.CLOUDFLARE_ACCOUNT_ID)}/ai/v1`,
        apiKey: config.CLOUDFLARE_API_TOKEN,
        // Free daily neuron allowance, then billed: not labelled free.
        freeTier: "none",
        ...common,
      }),
    );
  }
  if (config.LOCAL_PROVIDERS) {
    add(
      new OpenAICompatibleAdapter({
        id: "ollama",
        displayName: "Ollama",
        locality: "local",
        baseUrl: config.OLLAMA_BASE_URL,
        freeTier: "local",
        ...common,
      }),
    );
    add(
      new OpenAICompatibleAdapter({
        id: "lmstudio",
        displayName: "LM Studio",
        locality: "local",
        baseUrl: config.LMSTUDIO_BASE_URL,
        freeTier: "local",
        ...common,
      }),
    );
  }
  if (config.OPENAI_COMPATIBLE_BASE_URL) {
    add(
      new OpenAICompatibleAdapter({
        id: "openai_compatible",
        displayName: config.OPENAI_COMPATIBLE_NAME,
        locality: "cloud",
        baseUrl: config.OPENAI_COMPATIBLE_BASE_URL,
        ...(config.OPENAI_COMPATIBLE_API_KEY ? { apiKey: config.OPENAI_COMPATIBLE_API_KEY } : {}),
        freeTier: "none",
        ...common,
      }),
    );
  }
  return entries;
}

export interface CatalogEntry {
  provider: ProviderEntry;
  models: ModelDescriptor[];
  health: HealthStatus;
}

const CATALOG_TTL_MS = 10 * 60_000;
const FAILED_TTL_MS = 30_000;

/**
 * Provider set plus a cached model catalog. A provider whose catalog cannot be fetched
 * is reported as unhealthy with zero models, never with a made-up list.
 */
export class ProviderRegistry {
  private readonly byId = new Map<ProviderId, ProviderEntry>();
  private readonly cache = new Map<ProviderId, { at: number; ttl: number; entry: CatalogEntry }>();
  private embeddings: { at: number; ttl: number; models: ModelDescriptor[] } | null = null;
  private readonly inflight = new Map<ProviderId, Promise<CatalogEntry>>();

  constructor(entries: ProviderEntry[], private readonly now: () => number = Date.now) {
    for (const e of entries) this.byId.set(e.id, e);
  }

  list(): ProviderEntry[] {
    return [...this.byId.values()];
  }

  get(id: ProviderId): ProviderEntry | undefined {
    return this.byId.get(id);
  }

  async catalog(options: { refresh?: boolean } = {}): Promise<CatalogEntry[]> {
    return Promise.all(this.list().map((p) => this.catalogFor(p, options.refresh ?? false)));
  }

  /** Text-to-vector models of every reachable provider. Cached like the chat catalog. */
  async embeddingModels(): Promise<ModelDescriptor[]> {
    if (this.embeddings && this.now() - this.embeddings.at < this.embeddings.ttl) return this.embeddings.models;
    const results = await Promise.allSettled(this.list().map((p) => p.adapter.listEmbeddingModels(AbortSignal.timeout(10_000))));
    const models = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    const ttl = results.every((r) => r.status === "fulfilled") ? CATALOG_TTL_MS : FAILED_TTL_MS;
    this.embeddings = { at: this.now(), ttl, models };
    return models;
  }

  async findModel(provider: ProviderId, modelId: string): Promise<ModelDescriptor | undefined> {
    const entry = this.byId.get(provider);
    if (!entry) return undefined;
    return (await this.catalogFor(entry, false)).models.find((m) => m.providerModelId === modelId);
  }

  private catalogFor(provider: ProviderEntry, refresh: boolean): Promise<CatalogEntry> {
    const cached = this.cache.get(provider.id);
    if (!refresh && cached && this.now() - cached.at < cached.ttl) return Promise.resolve(cached.entry);
    const pending = this.inflight.get(provider.id);
    if (pending) return pending;

    const load = (async (): Promise<CatalogEntry> => {
      const started = this.now();
      try {
        const models = await provider.adapter.listModels(AbortSignal.timeout(10_000));
        const entry = { provider, models, health: { ok: true, latencyMs: this.now() - started, checkedAt: this.now() } };
        this.cache.set(provider.id, { at: this.now(), ttl: CATALOG_TTL_MS, entry });
        return entry;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unavailable";
        const entry = { provider, models: [], health: { ok: false, latencyMs: null, checkedAt: this.now(), message } };
        this.cache.set(provider.id, { at: this.now(), ttl: FAILED_TTL_MS, entry });
        return entry;
      } finally {
        this.inflight.delete(provider.id);
      }
    })();
    this.inflight.set(provider.id, load);
    return load;
  }
}
