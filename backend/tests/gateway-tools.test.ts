import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, CreateApiKeyResponseSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let key: string;

const WEATHER = {
  type: "function",
  function: { name: "get_weather", description: "Current weather", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } },
};

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({}, undefined, {
    providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  const reg = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: "tools@example.com", password: "a-strong-password-9", device: { name: "t", platform: "web" } },
  });
  const session = AuthResponseSchema.parse(reg.json()).tokens.accessToken;
  const created = await ctx.app.inject({ method: "POST", url: "/v1/api-keys", headers: { authorization: `Bearer ${session}` }, payload: { name: "tools" } });
  key = CreateApiKeyResponseSchema.parse(created.json()).key;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const complete = (payload: object) =>
  ctx.app.inject({ method: "POST", url: "/openai/v1/chat/completions", headers: { authorization: `Bearer ${key}` }, payload });

describe("gateway tool calling", () => {
  it("passes tools to the provider and returns the assembled tool call", async () => {
    const before = fake.calls.length;
    const res = await complete({ model: "openrouter:tool-model", messages: [{ role: "user", content: "Weather in Paris?" }], tools: [WEATHER], tool_choice: "auto" });
    expect(res.statusCode).toBe(200);
    const sent = fake.calls.slice(before).find((c) => c.path === "/chat/completions") as unknown as { messages: unknown[] };
    expect(sent).toBeDefined();
    const choice = res.json().choices[0];
    expect(choice.finish_reason).toBe("tool_calls");
    expect(choice.message.content).toBeNull();
    expect(choice.message.tool_calls).toEqual([{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }]);
  });

  it("streams tool-call fragments in OpenAI chunk format", async () => {
    const res = await complete({ model: "openrouter:tool-model", stream: true, messages: [{ role: "user", content: "Weather?" }], tools: [WEATHER] });
    const chunks = res.body
      .split("\n\n")
      .filter((b) => b.startsWith("data: ") && !b.includes("[DONE]"))
      .map((b) => JSON.parse(b.slice(6)));
    const calls = chunks.flatMap((c) => c.choices[0]?.delta?.tool_calls ?? []);
    expect(calls[0]).toMatchObject({ index: 0, id: "call_1", type: "function", function: { name: "get_weather" } });
    expect(calls.map((c: { function: { arguments?: string } }) => c.function.arguments ?? "").join("")).toBe('{"city":"Paris"}');
    expect(chunks.find((c) => c.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe("tool_calls");
  });

  it("forwards tool results and the assistant's tool calls back to the provider", async () => {
    const before = fake.calls.length;
    const res = await complete({
      model: "openrouter:tool-model",
      tools: [WEATHER],
      messages: [
        { role: "user", content: "Weather in Paris?" },
        { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] },
        { role: "tool", tool_call_id: "call_1", content: '{"temp_c":18}' },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().choices[0].message.content).toBe("Hello world");
    const sent = fake.calls.slice(before).find((c) => c.path === "/chat/completions");
    expect(sent?.messages?.[1]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }],
    });
    expect(sent?.messages?.[2]).toEqual({ role: "tool", content: '{"temp_c":18}', tool_call_id: "call_1" });
  });

  it("validates tool requests", async () => {
    const badName = await complete({ model: "auto", messages: [{ role: "user", content: "x" }], tools: [{ type: "function", function: { name: "has space" } }] });
    expect(badName.statusCode).toBe(400);
    const noId = await complete({ model: "auto", messages: [{ role: "tool", content: "x" }] });
    expect(noId.statusCode).toBe(400);
    expect(noId.json().error.message).toMatch(/tool_call_id/);
    const legacy = await complete({ model: "auto", messages: [{ role: "user", content: "x" }], functions: [] });
    expect(legacy.statusCode).toBe(400);
    expect(legacy.json().error.code).toBe("unsupported_parameter");
  });
});
