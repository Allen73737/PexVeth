import { createHash } from "node:crypto";

export interface CachedGatewayCompletion {
  resolvedModel: string;
  body: Record<string, unknown>;
  expiresAt: number;
}

/**
 * Bounded LRU + TTL cache for deterministic or explicitly cacheable gateway responses.
 * Keys include ownerId + requested model + full request parameters so tenants never share entries.
 */
export class GatewayResponseCache {
  private readonly store = new Map<string, CachedGatewayCompletion>();

  constructor(
    private readonly maxEntries = 250,
    private readonly ttlMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  static keyFor(parts: unknown): string {
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  }

  get(key: string): CachedGatewayCompletion | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.store.delete(key);
      return null;
    }
    // Refresh insertion order for LRU eviction.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  set(key: string, value: Omit<CachedGatewayCompletion, "expiresAt">): void {
    if (this.store.has(key)) this.store.delete(key);
    while (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (!oldest) break;
      this.store.delete(oldest);
    }
    this.store.set(key, { ...value, expiresAt: this.now() + this.ttlMs });
  }

  get size(): number {
    return this.store.size;
  }
}
