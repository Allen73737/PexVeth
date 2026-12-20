import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { AuthResponseSchema, CreateApiKeyResponseSchema, UsageResponseSchema } from "@pexveth/api-contracts";
import { queryRows } from "../database/client";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let session: string;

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
    payload: { email: "dev@example.com", password: "a-strong-password-9", device: { name: "t", platform: "web" } },
  });
  session = AuthResponseSchema.parse(res.json()).tokens.accessToken;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const asUser = () => ({ authorization: `Bearer ${session}` });
const asKey = (key: string) => ({ authorization: `Bearer ${key}` });

async function createKey(payload: object = { name: "Test key" }) {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/api-keys", headers: asUser(), payload });
  expect(res.statusCode).toBe(201);
  expect(res.headers["cache-control"]).toBe("no-store");
  return CreateApiKeyResponseSchema.parse(res.json());
}

const complete = (key: string, payload: object) =>
  ctx.app.inject({ method: "POST", url: "/openai/v1/chat/completions", headers: asKey(key), payload });

describe("API keys", () => {
  it("shows the key once and stores only a keyed digest", async () => {
    const { key, apiKey } = await createKey();
    expect(key).toMatch(/^pv_live_[A-Za-z0-9_-]{43}$/);
    expect(apiKey.prefix).toBe(key.slice(0, 12));
    const rows = await queryRows<{ digest: string }>(ctx.database.db, sql`select digest from api_keys`);
    expect(JSON.stringify(rows)).not.toContain(key);
    const list = await ctx.app.inject({ method: "GET", url: "/v1/api-keys", headers: asUser() });
    expect(list.body).not.toContain(key);
  });

  it("rejects missing, malformed, unknown and revoked keys identically", async () => {
    const { key, apiKey } = await createKey();
    const payload = { model: "openrouter:ok-model", messages: [{ role: "user", content: "hi" }] };
    const missing = await ctx.app.inject({ method: "POST", url: "/openai/v1/chat/completions", payload });
    expect(missing.statusCode).toBe(401);
    expect((await complete("nope", payload)).json().error.type).toBe("authentication_error");
    expect((await complete(`pv_live_${"x".repeat(43)}`, payload)).statusCode).toBe(401);

    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/api-keys/${apiKey.id}`, headers: asUser() })).statusCode).toBe(204);
    const revoked = await complete(key, payload);
    expect(revoked.statusCode).toBe(401);
    expect(revoked.json().error.message).toBe("Invalid API key");
  });

  it("does not accept a session token as an API key, or an API key as a session", async () => {
    const { key } = await createKey();
    expect((await complete(session, { model: "auto", messages: [{ role: "user", content: "x" }] })).statusCode).toBe(401);
    expect((await ctx.app.inject({ method: "GET", url: "/v1/auth/me", headers: asKey(key) })).statusCode).toBe(401);
  });
});

describe("OpenAI-compatible gateway", () => {
  it("returns a chat.completion with usage and the resolved model", async () => {
    const { key } = await createKey();
    const res = await complete(key, { model: "openrouter:ok-model", messages: [{ role: "user", content: "hi" }] });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-pexveth-model"]).toBe("openrouter:ok-model");
    const body = res.json();
    expect(body).toMatchObject({
      object: "chat.completion",
      model: "openrouter:ok-model",
      choices: [{ index: 0, message: { role: "assistant", content: "Hello world" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    });
  });

  it("streams OpenAI-format chunks ending in [DONE], with usage when requested", async () => {
    const { key } = await createKey();
    const res = await complete(key, {
      model: "openrouter:ok-model",
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "system", content: "be brief" }, { role: "user", content: [{ type: "text", text: "hi" }] }],
    });
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    const datas = res.body.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => b.slice(6));
    expect(datas.at(-1)).toBe("[DONE]");
    const chunks = datas.slice(0, -1).map((d) => JSON.parse(d));
    expect(chunks[0].choices[0].delta).toEqual({ role: "assistant", content: "Hel" });
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("Hello world");
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe("stop");
    expect(chunks.at(-1).usage).toEqual({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  });

  it("enforces the key's model allow-list and paid policy", async () => {
    const { key } = await createKey({ name: "restricted", allowedModels: ["openrouter:ok-model"] });
    const denied = await complete(key, { model: "openrouter:server-error", messages: [{ role: "user", content: "x" }] });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("model_not_allowed");

    const models = await ctx.app.inject({ method: "GET", url: "/openai/v1/models", headers: asKey(key) });
    expect(models.json().data.map((m: { id: string }) => m.id)).toEqual(["pexveth/auto", "openrouter:ok-model"]);

    const free = await createKey({ name: "free only" });
    const list = await ctx.app.inject({ method: "GET", url: "/openai/v1/models", headers: asKey(free.key) });
    expect(list.json().data.map((m: { id: string }) => m.id)).not.toContain("openrouter:paid-model");
  });

  it("rejects unsupported features instead of silently degrading", async () => {
    const { key } = await createKey();
    // Tools are supported (gateway-tools.test.ts); the legacy `functions` field is not.
    const legacy = await complete(key, { model: "auto", messages: [{ role: "user", content: "x" }], functions: [{ name: "f" }] });
    expect(legacy.statusCode).toBe(400);
    expect(legacy.json().error.code).toBe("unsupported_parameter");
    const n = await complete(key, { model: "auto", messages: [{ role: "user", content: "x" }], n: 3 });
    expect(n.statusCode).toBe(400);
  });

  it("maps provider failures to OpenAI error types and never leaks provider details", async () => {
    const { key } = await createKey();
    const res = await complete(key, { model: "openrouter:rate-limited", messages: [{ role: "user", content: "x" }] });
    expect(res.statusCode).toBe(429);
    expect(res.json().error.type).toBe("rate_limit_error");
    const unknown = await complete(key, { model: "openrouter:nope", messages: [{ role: "user", content: "x" }] });
    expect(unknown.statusCode).toBe(404);
  });

  it("records every request for usage, with tokens only when the provider reported them", async () => {
    const usage = UsageResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/usage?days=1", headers: asUser() })).json());
    // Two successes (plain + streamed) and two provider-side failures; auth and validation
    // rejections are answered before a request is accepted, so they are not usage.
    expect(usage.totals.requests).toBe(4);
    expect(usage.totals.errors).toBe(2);
    expect(usage.totals.inputTokens).toBe(14);
    expect(usage.byModel.find((m) => m.model === "openrouter:ok-model")?.requests).toBe(2);
    expect(usage.recent[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("embeddings", () => {
  const embed = (key: string, payload: object) => ctx.app.inject({ method: "POST", url: "/openai/v1/embeddings", headers: asKey(key), payload });

  it("returns vectors in input order, as numbers or base64, and records the tokens", async () => {
    const { key } = await createKey();
    const res = await embed(key, { model: "openrouter:free-embed", input: ["a", "bbb"] });
    expect(res.json()).toMatchObject({ object: "list", data: [{ index: 0, embedding: [1, 0.5] }, { index: 1, embedding: [3, 0.5] }], usage: { prompt_tokens: 4 } });
    const packed = (await embed(key, { model: "openrouter:free-embed", input: "four", encoding_format: "base64" })).json().data[0].embedding as string;
    const bytes = Buffer.from(packed, "base64");
    expect([bytes.readFloatLE(0), bytes.readFloatLE(4)]).toEqual([4, 0.5]);
    const usage = UsageResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/usage?days=1", headers: asUser() })).json());
    expect(usage.byModel.find((m) => m.model === "openrouter:free-embed")).toMatchObject({ requests: 2, inputTokens: 8 });
  });

  it("needs an exact, allowed model, and never pairs a vector with the wrong text", async () => {
    const { key } = await createKey();
    for (const model of ["auto", "openrouter:ok-model"]) expect((await embed(key, { model, input: "x" })).statusCode).toBe(404);
    // No published price, so it counts as paid.
    expect((await embed(key, { model: "openrouter:text-embedding-3-small", input: "x" })).statusCode).toBe(403);
    expect((await embed(key, { model: "openrouter:free-embed", input: [] })).statusCode).toBe(400);
    expect((await embed(key, { model: "openrouter:short-embed", input: ["a", "b"] })).statusCode).toBe(502);
    const limited = await createKey({ name: "chat only", allowedModels: ["openrouter:ok-model"] });
    expect((await embed(limited.key, { model: "openrouter:free-embed", input: "x" })).statusCode).toBe(403);
    const listed = (await ctx.app.inject({ method: "GET", url: "/openai/v1/models", headers: asKey(key) })).json().data.map((m: { id: string }) => m.id);
    expect(listed).toContain("openrouter:free-embed");
    // Chat's own list stays chat only.
    expect((await ctx.app.inject({ method: "GET", url: "/v1/models", headers: asUser() })).body).not.toContain("free-embed");
  });
});
