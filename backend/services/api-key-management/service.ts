import { createHmac, randomBytes } from "node:crypto";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { API_KEY_PREFIX, type ApiKeySummary, type CreateApiKeyRequest, type UpdateApiKeyRequest, type UsageResponse } from "@pexveth/api-contracts";
import { createId } from "@pexveth/shared-utils";
import { AttemptLimiter } from "../../auth/rate-limiter";
import type { Config } from "../../core/config";
import { AppError } from "../../core/errors";
import type { Database } from "../../database/client";
import { apiKeys, apiRequests } from "../../database/schema";

/** Development/test only. Production refuses to start without API_KEY_PEPPER (core/config.ts). */
const DEV_PEPPER = "pexveth-development-pepper-NOT-FOR-PRODUCTION";
const MAX_ACTIVE_KEYS = 25;

type KeyRow = typeof apiKeys.$inferSelect;

export interface ApiKeyPrincipal {
  keyId: string;
  ownerId: string;
  allowedModels: string[] | null;
  allowPaid: boolean;
  monthlyBudgetCents: number | null;
}

/** Start of the current calendar month in UTC: budgets reset then. */
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Cost of one request in millionths of a USD. Prices are USD per million tokens, so tokens × price
 * is already in micro-dollars. Free models cost 0; unknown tokens or prices give null (never guessed).
 */
export function costMicros(
  model: { freeTier: boolean; pricing: { inputPerMTok: number; outputPerMTok: number } | null } | undefined,
  usage: { inputTokens: number | null; outputTokens: number | null } | null | undefined,
): number | null {
  if (!model) return null;
  if (model.freeTier) return 0;
  if (!model.pricing || usage?.inputTokens == null || usage.outputTokens == null) return null;
  return Math.round(usage.inputTokens * model.pricing.inputPerMTok + usage.outputTokens * model.pricing.outputPerMTok);
}

type Spend = { micros: number; unpriced: number };

function toSummary(row: KeyRow, spend: Spend = { micros: 0, unpriced: 0 }): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    allowedModels: row.allowedModels,
    allowPaid: row.allowPaid,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    monthlyBudgetUsd: row.monthlyBudgetCents == null ? null : row.monthlyBudgetCents / 100,
    spentThisMonthUsd: spend.micros / 1_000_000,
    unpricedThisMonth: spend.unpriced,
  };
}

export class ApiKeyService {
  private readonly pepper: string;
  private readonly limiter: AttemptLimiter;

  constructor(
    private readonly db: Database,
    config: Config,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.pepper = config.API_KEY_PEPPER ?? DEV_PEPPER;
    this.limiter = new AttemptLimiter(config.API_KEY_RATE_LIMIT_PER_MINUTE, 60_000);
  }

  digest(key: string): string {
    return createHmac("sha256", this.pepper).update(key).digest("hex");
  }

  async create(ownerId: string, input: CreateApiKeyRequest): Promise<{ key: string; apiKey: ApiKeySummary }> {
    const [count] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(apiKeys)
      .where(and(eq(apiKeys.ownerId, ownerId), isNull(apiKeys.revokedAt)));
    if ((count?.n ?? 0) >= MAX_ACTIVE_KEYS) {
      throw new AppError("conflict", `You can have at most ${MAX_ACTIVE_KEYS} active keys. Revoke one first.`);
    }
    const key = API_KEY_PREFIX + randomBytes(32).toString("base64url");
    const expiresAt = input.expiresInDays ? new Date(this.now().getTime() + input.expiresInDays * 86_400_000) : null;
    const [row] = await this.db
      .insert(apiKeys)
      .values({
        id: createId("apiKey"),
        ownerId,
        name: input.name,
        prefix: key.slice(0, API_KEY_PREFIX.length + 4),
        digest: this.digest(key),
        allowedModels: input.allowedModels ?? null,
        allowPaid: input.allowPaid ?? false,
        expiresAt,
        monthlyBudgetCents: input.monthlyBudgetUsd == null ? null : Math.round(input.monthlyBudgetUsd * 100),
      })
      .returning();
    if (!row) throw new AppError("internal_error", "Could not create the key");
    return { key, apiKey: toSummary(row) };
  }

  async list(ownerId: string): Promise<ApiKeySummary[]> {
    const rows = await this.db.select().from(apiKeys).where(eq(apiKeys.ownerId, ownerId)).orderBy(desc(apiKeys.createdAt));
    const spend = await this.monthSpend(ownerId);
    return rows.map((r) => toSummary(r, spend.get(r.id)));
  }

  /** Known spend and unpriced successful requests per key, this calendar month. */
  private async monthSpend(ownerId: string, keyId?: string): Promise<Map<string, Spend>> {
    const rows = await this.db
      .select({
        keyId: apiRequests.apiKeyId,
        micros: sql<number>`coalesce(sum(${apiRequests.costMicros}), 0)::bigint`,
        unpriced: sql<number>`count(*) filter (where ${apiRequests.statusCode} < 400 and ${apiRequests.costMicros} is null)::int`,
      })
      .from(apiRequests)
      .where(
        and(
          eq(apiRequests.ownerId, ownerId),
          gte(apiRequests.createdAt, monthStart(this.now())),
          keyId ? eq(apiRequests.apiKeyId, keyId) : undefined,
        ),
      )
      .groupBy(apiRequests.apiKeyId);
    return new Map(rows.filter((r) => r.keyId).map((r) => [r.keyId!, { micros: Number(r.micros), unpriced: Number(r.unpriced) }]));
  }

  /** Set or clear a key's monthly budget. */
  async update(ownerId: string, keyId: string, patch: UpdateApiKeyRequest): Promise<ApiKeySummary> {
    const [row] = await this.db
      .update(apiKeys)
      .set({ monthlyBudgetCents: patch.monthlyBudgetUsd == null ? null : Math.round(patch.monthlyBudgetUsd * 100) })
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.ownerId, ownerId)))
      .returning();
    if (!row) throw new AppError("not_found", "API key not found");
    return toSummary(row, (await this.monthSpend(ownerId, keyId)).get(keyId));
  }

  /** The key's budget is used up for this month. Unknown costs do not count (they are reported separately). */
  async overBudget(who: ApiKeyPrincipal): Promise<{ over: boolean; spentUsd: number; budgetUsd: number | null }> {
    if (who.monthlyBudgetCents == null) return { over: false, spentUsd: 0, budgetUsd: null };
    const spent = (await this.monthSpend(who.ownerId, who.keyId)).get(who.keyId)?.micros ?? 0;
    return { over: spent >= who.monthlyBudgetCents * 10_000, spentUsd: spent / 1_000_000, budgetUsd: who.monthlyBudgetCents / 100 };
  }

  async revoke(ownerId: string, keyId: string): Promise<void> {
    const rows = await this.db
      .update(apiKeys)
      .set({ revokedAt: this.now() })
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.ownerId, ownerId), isNull(apiKeys.revokedAt)))
      .returning({ id: apiKeys.id });
    if (rows.length === 0) throw new AppError("not_found", "API key not found");
  }

  /** Resolves a presented key. Every failure gives the same answer, so keys cannot be probed. */
  async authenticate(key: string): Promise<ApiKeyPrincipal> {
    const invalid = new AppError("unauthenticated", "Invalid API key");
    if (!key.startsWith(API_KEY_PREFIX) || key.length > 200) throw invalid;
    const [row] = await this.db.select().from(apiKeys).where(eq(apiKeys.digest, this.digest(key))).limit(1);
    if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= this.now())) throw invalid;

    const wait = this.limiter.retryAfter(row.id);
    if (wait > 0) throw new AppError("rate_limited", "Rate limit exceeded for this API key", { retryAfterSeconds: wait });
    this.limiter.recordFailure(row.id); // counts every request in the window
    void this.db
      .update(apiKeys)
      .set({ lastUsedAt: this.now() })
      .where(eq(apiKeys.id, row.id))
      .catch(() => {});
    return { keyId: row.id, ownerId: row.ownerId, allowedModels: row.allowedModels, allowPaid: row.allowPaid, monthlyBudgetCents: row.monthlyBudgetCents };
  }

  async recordRequest(entry: typeof apiRequests.$inferInsert): Promise<void> {
    await this.db.insert(apiRequests).values(entry);
  }

  async usage(ownerId: string, days: number): Promise<UsageResponse> {
    const to = this.now();
    const from = new Date(to.getTime() - days * 86_400_000);
    const where = and(eq(apiRequests.ownerId, ownerId), gte(apiRequests.createdAt, from));
    const [totals] = await this.db
      .select({
        requests: sql<number>`count(*)::int`,
        errors: sql<number>`count(*) filter (where ${apiRequests.statusCode} >= 400)::int`,
        inputTokens: sql<number>`coalesce(sum(${apiRequests.inputTokens}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${apiRequests.outputTokens}), 0)::int`,
        requestsWithoutUsage: sql<number>`count(*) filter (where ${apiRequests.statusCode} < 400 and ${apiRequests.inputTokens} is null)::int`,
        costMicros: sql<number>`coalesce(sum(${apiRequests.costMicros}), 0)::bigint`,
        requestsWithoutCost: sql<number>`count(*) filter (where ${apiRequests.statusCode} < 400 and ${apiRequests.costMicros} is null)::int`,
      })
      .from(apiRequests)
      .where(where);
    const modelExpr = sql<string>`coalesce(${apiRequests.resolvedModel}, ${apiRequests.requestedModel})`;
    const byModel = await this.db
      .select({
        model: modelExpr,
        requests: sql<number>`count(*)::int`,
        errors: sql<number>`count(*) filter (where ${apiRequests.statusCode} >= 400)::int`,
        inputTokens: sql<number>`coalesce(sum(${apiRequests.inputTokens}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${apiRequests.outputTokens}), 0)::int`,
      })
      .from(apiRequests)
      .where(where)
      .groupBy(modelExpr)
      .orderBy(desc(sql`count(*)`))
      .limit(50);
    const recent = await this.db.select().from(apiRequests).where(where).orderBy(desc(apiRequests.createdAt)).limit(50);
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      totals: totals
        ? {
            requests: totals.requests,
            errors: totals.errors,
            inputTokens: totals.inputTokens,
            outputTokens: totals.outputTokens,
            requestsWithoutUsage: totals.requestsWithoutUsage,
            costUsd: Number(totals.costMicros) / 1_000_000,
            requestsWithoutCost: totals.requestsWithoutCost,
          }
        : { requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, requestsWithoutUsage: 0, costUsd: 0, requestsWithoutCost: 0 },
      byModel,
      recent: recent.map((r) => ({
        id: r.id,
        apiKeyId: r.apiKeyId,
        requestedModel: r.requestedModel,
        resolvedModel: r.resolvedModel,
        statusCode: r.statusCode,
        errorCode: r.errorCode,
        streamed: r.streamed,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        latencyMs: r.latencyMs,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }
}
