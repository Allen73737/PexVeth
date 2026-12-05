import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, CreateApiKeyResponseSchema, ModelAliasListResponseSchema, ModelAliasResponseSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let session: string;
let otherSession: string;

async function register(email: string) {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  return AuthResponseSchema.parse(res.json()).tokens.accessToken;
}

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({ API_KEY_RATE_LIMIT_PER_MINUTE: "100" }, undefined, {
    providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  session = await register("alias@example.com");
  otherSession = await register("alias-other@example.com");
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const asUser = (t = session) => ({ authorization: `Bearer ${t}` });
const createAlias = (payload: object, t = session) => ctx.app.inject({ method: "POST", url: "/v1/model-aliases", headers: asUser(t), payload });
async function key(payload: object = { name: "k" }, t = session) {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/api-keys", headers: asUser(t), payload });
  return CreateApiKeyResponseSchema.parse(res.json()).key;
}
const complete = (k: string, model: string) =>
  ctx.app.inject({ method: "POST", url: "/openai/v1/chat/completions", headers: { authorization: `Bearer ${k}` }, payload: { model, messages: [{ role: "user", content: "hi" }] } });

describe("model aliases", () => {
  it("creates, lists, updates and deletes aliases with validation", async () => {
    const created = await createAlias({ name: "fast", description: "Quick answers", models: ["openrouter:server-error", "openrouter:ok-model"] });
    expect(created.statusCode).toBe(201);
    const { alias } = ModelAliasResponseSchema.parse(created.json());
    expect(alias).toMatchObject({ name: "fast", models: ["openrouter:server-error", "openrouter:ok-model"] });

    for (const bad of [
      { name: "Fast", models: ["openrouter:ok-model"] },
      { name: "auto", models: ["openrouter:ok-model"] },
      { name: "x", models: [] },
      { name: "x", models: ["openrouter:ok-model", "openrouter:ok-model"] },
      { name: "x", models: ["not-a-ref"] },
      { name: "x", models: Array.from({ length: 6 }, (_, i) => `openrouter:m${i}`) },
    ]) {
      expect((await createAlias(bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await createAlias({ name: "fast", models: ["openrouter:ok-model"] })).statusCode).toBe(409);

    const patched = await ctx.app.inject({ method: "PATCH", url: `/v1/model-aliases/${alias.id}`, headers: asUser(), payload: { description: "Fastest first" } });
    expect(ModelAliasResponseSchema.parse(patched.json()).alias.description).toBe("Fastest first");
    const list = ModelAliasListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/model-aliases", headers: asUser() })).json());
    expect(list.aliases.map((a) => a.name)).toContain("fast");

    const temp = ModelAliasResponseSchema.parse((await createAlias({ name: "temp", models: ["openrouter:ok-model"] })).json()).alias;
    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/model-aliases/${temp.id}`, headers: asUser(), payload: {} })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/model-aliases/${temp.id}`, headers: asUser(otherSession), payload: {} })).statusCode).toBe(404);
  });

  it("falls through the chain to the first model that works", async () => {
    const k = await key();
    const res = await complete(k, "pexveth/fast");
    expect(res.statusCode).toBe(200);
    expect(res.json().model).toBe("openrouter:ok-model");
    expect(res.headers["x-pexveth-model"]).toBe("openrouter:ok-model");
  });

  it("skips paid models for keys that do not allow them, and appears in /models", async () => {
    await createAlias({ name: "smart", models: ["openrouter:paid-model", "openrouter:ok-model"] });
    const free = await key({ name: "free" });
    expect((await complete(free, "pexveth/smart")).json().model).toBe("openrouter:ok-model");
    const paid = await key({ name: "paid", allowPaid: true });
    expect((await complete(paid, "pexveth/smart")).json().model).toBe("openrouter:paid-model");

    const models = await ctx.app.inject({ method: "GET", url: "/openai/v1/models", headers: { authorization: `Bearer ${free}` } });
    expect(models.json().data.map((m: { id: string }) => m.id)).toEqual(expect.arrayContaining(["pexveth/fast", "pexveth/smart"]));
  });

  it("respects key allow-lists and keeps aliases private", async () => {
    await createAlias({ name: "safe", models: ["openrouter:ok-model"] });
    const limited = await key({ name: "limited", allowedModels: ["openrouter:ok-model"] });
    expect((await complete(limited, "pexveth/safe")).statusCode).toBe(200);
    const denied = await complete(limited, "pexveth/fast");
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("model_not_allowed");
    const byName = await key({ name: "by name", allowedModels: ["pexveth/fast"] });
    expect((await complete(byName, "pexveth/fast")).statusCode).toBe(200);

    expect((await complete(limited, "pexveth/nope")).statusCode).toBe(404);
    const someoneElse = await key({ name: "other" }, otherSession);
    expect((await complete(someoneElse, "pexveth/fast")).statusCode).toBe(404);
  });
});
