import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@pexveth/shared-utils";
import { ApiKeyListResponseSchema, AuthResponseSchema, CreateApiKeyResponseSchema, UsageResponseSchema } from "@pexveth/api-contracts";
import { apiRequests } from "../database/schema";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { costMicros, monthStart } from "../services/api-key-management/service";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let session: string;
let ownerId: string;

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({ API_KEY_RATE_LIMIT_PER_MINUTE: "100" }, undefined, {
    providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: "budget@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  const auth = AuthResponseSchema.parse(res.json());
  session = auth.tokens.accessToken;
  ownerId = auth.user.id;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const asUser = () => ({ authorization: `Bearer ${session}` });
const complete = (k: string, model: string) =>
  ctx.app.inject({ method: "POST", url: "/openai/v1/chat/completions", headers: { authorization: `Bearer ${k}` }, payload: { model, messages: [{ role: "user", content: "hi" }] } });
const keyRow = async (id: string) =>
  ApiKeyListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/api-keys", headers: asUser() })).json()).apiKeys.find((k) => k.id === id)!;

describe("cost", () => {
  it("prices requests from reported tokens and never guesses", () => {
    const paid = { freeTier: false, pricing: { inputPerMTok: 1, outputPerMTok: 2 } };
    expect(costMicros(paid, { inputTokens: 7, outputTokens: 3 })).toBe(13);
    expect(costMicros({ freeTier: true, pricing: null }, { inputTokens: 1000, outputTokens: 1000 })).toBe(0);
    expect(costMicros(paid, { inputTokens: null, outputTokens: null })).toBeNull();
    expect(costMicros({ freeTier: false, pricing: null }, { inputTokens: 1, outputTokens: 1 })).toBeNull();
    expect(costMicros(undefined, { inputTokens: 1, outputTokens: 1 })).toBeNull();
    expect(monthStart(new Date("2026-12-31T23:59:00Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("monthly budgets", () => {
  it("tracks spend per key, stops at the budget, and can be raised or removed", async () => {
    const created = CreateApiKeyResponseSchema.parse(
      (await ctx.app.inject({ method: "POST", url: "/v1/api-keys", headers: asUser(), payload: { name: "capped", allowPaid: true, monthlyBudgetUsd: 0.01 } })).json(),
    );
    expect(created.apiKey.monthlyBudgetUsd).toBe(0.01);
    const k = created.key;

    expect((await complete(k, "openrouter:paid-model")).statusCode).toBe(200);
    expect((await complete(k, "openrouter:ok-model")).statusCode).toBe(200);
    const after = await keyRow(created.apiKey.id);
    expect(after.spentThisMonthUsd).toBeCloseTo(0.000013, 9);
    expect(after.unpricedThisMonth).toBe(0);

    // Simulate earlier spend reaching the cap.
    await ctx.database.db.insert(apiRequests).values({
      id: createId("request"),
      ownerId,
      apiKeyId: created.apiKey.id,
      endpoint: "/openai/v1/chat/completions",
      requestedModel: "openrouter:paid-model",
      resolvedModel: "openrouter:paid-model",
      provider: "openrouter",
      statusCode: 200,
      streamed: false,
      costMicros: 10_000,
      latencyMs: 1,
    });
    const blocked = await complete(k, "openrouter:ok-model");
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toMatchObject({ type: "insufficient_quota", code: "budget_exceeded" });

    const raised = await ctx.app.inject({ method: "PATCH", url: `/v1/api-keys/${created.apiKey.id}`, headers: asUser(), payload: { monthlyBudgetUsd: 1 } });
    expect(raised.json().apiKey.monthlyBudgetUsd).toBe(1);
    expect((await complete(k, "openrouter:ok-model")).statusCode).toBe(200);

    await ctx.app.inject({ method: "PATCH", url: `/v1/api-keys/${created.apiKey.id}`, headers: asUser(), payload: { monthlyBudgetUsd: null } });
    expect((await keyRow(created.apiKey.id)).monthlyBudgetUsd).toBeNull();
    expect((await ctx.app.inject({ method: "PATCH", url: `/v1/api-keys/${created.apiKey.id}`, headers: asUser(), payload: { monthlyBudgetUsd: 0 } })).statusCode).toBe(400);

    const usage = UsageResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/usage?days=1", headers: asUser() })).json());
    expect(usage.totals.costUsd).toBeCloseTo(0.010013, 9);
    expect(usage.totals.requestsWithoutCost).toBe(0);
  });

  it("keeps keys without a budget uncapped", async () => {
    const k = CreateApiKeyResponseSchema.parse((await ctx.app.inject({ method: "POST", url: "/v1/api-keys", headers: asUser(), payload: { name: "open" } })).json());
    expect(k.apiKey.monthlyBudgetUsd).toBeNull();
    expect((await complete(k.key, "openrouter:ok-model")).statusCode).toBe(200);
  });
});
