import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthResponseSchema,
  ChatStreamEventSchema,
  ConversationDetailSchema,
  ConversationListResponseSchema,
  ModelListResponseSchema,
  ProviderListResponseSchema,
  type ChatStreamEvent,
} from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { deriveTitle, likePattern, snippetAround } from "../services/chat/service";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let token: string;

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({
    id: "groq",
    displayName: "Fake Groq",
    locality: "cloud",
    baseUrl: fake.baseUrl,
    apiKey: "gsk_test_secret",
    freeTier: "all",
  });
  ctx = await createTestContext({}, undefined, {
    providers: [{ id: "groq", displayName: "Fake Groq", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: "chat@example.com", password: "a-strong-password-1", device: { name: "t", platform: "windows" } },
  });
  token = AuthResponseSchema.parse(res.json()).tokens.accessToken;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const auth = () => ({ authorization: `Bearer ${token}` });

function parseSse(body: string): ChatStreamEvent[] {
  return body
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => ChatStreamEventSchema.parse(JSON.parse(b.slice(6))));
}

describe("AI routes", () => {
  it("requires sign-in", async () => {
    for (const url of ["/v1/providers", "/v1/models"]) {
      expect((await ctx.app.inject({ method: "GET", url })).statusCode).toBe(401);
    }
    const res = await ctx.app.inject({ method: "POST", url: "/v1/chat/stream", payload: { model: "auto", messages: [{ role: "user", content: "hi" }] } });
    expect(res.statusCode).toBe(401);
  });

  it("lists providers with health and model counts, and never exposes keys", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/v1/providers", headers: auth() });
    const { providers } = ProviderListResponseSchema.parse(res.json());
    expect(providers).toEqual([
      expect.objectContaining({ id: "groq", status: "ok", modelCount: 10, circuit: "closed", locality: "cloud" }),
    ]);
    expect(res.body).not.toContain("gsk_test_secret");
  });

  it("lists models with refs usable for chat", async () => {
    const { models } = ModelListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/models", headers: auth() })).json());
    expect(models.find((m) => m.ref === "groq:ok-model")).toMatchObject({ providerName: "Fake Groq", freeTier: true });
  });

  it("streams a chat completion over SSE", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/chat/stream",
      headers: auth(),
      payload: { model: "groq:ok-model", messages: [{ role: "user", content: "hi" }] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    expect(res.headers["x-request-id"]).toBeTruthy();
    const events = parseSse(res.body);
    expect(events[0]).toMatchObject({ type: "route", model: "groq:ok-model" });
    expect(events.filter((e) => e.type === "delta").map((e) => (e.type === "delta" ? e.text : "")).join("")).toBe("Hello world");
    expect(events.at(-1)).toMatchObject({ type: "done", usage: { inputTokens: 7, outputTokens: 3 } });
  });

  it("ends the stream with a user-safe error event when the provider fails", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/chat/stream",
      headers: auth(),
      payload: { model: "groq:bad-key", messages: [{ role: "user", content: "hi" }], allowFallback: false },
    });
    const last = parseSse(res.body).at(-1);
    expect(last).toMatchObject({ type: "error", code: "authentication", retryable: false });
    expect(res.body).not.toContain("Invalid API Key");
  });

  it("rejects unknown models and invalid bodies before streaming", async () => {
    const unknown = await ctx.app.inject({
      method: "POST",
      url: "/v1/chat/stream",
      headers: auth(),
      payload: { model: "groq:does-not-exist", messages: [{ role: "user", content: "hi" }] },
    });
    expect(unknown.statusCode).toBe(404);
    const invalid = await ctx.app.inject({ method: "POST", url: "/v1/chat/stream", headers: auth(), payload: { model: "auto", messages: [] } });
    expect(invalid.statusCode).toBe(400);
  });
});

describe("conversations", () => {
  async function create(headers = auth()) {
    const res = await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers, payload: {} });
    expect(res.statusCode).toBe(201);
    return res.json().conversation.id as string;
  }
  const detail = async (id: string) =>
    ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: auth() })).json());
  const replyTo = (id: string, payload: object) =>
    ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: auth(), payload });

  it("derives readable titles", () => {
    expect(deriveTitle("  How do   I centre a div?  ")).toBe("How do I centre a div?");
    const long = deriveTitle("Explain the difference between optimistic and pessimistic locking in databases please");
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long.endsWith("…")).toBe(true);
    expect(deriveTitle("   ")).toBe("New chat");
  });

  it("stores the user message and the streamed answer, and titles the chat", async () => {
    const id = await create();
    const res = await replyTo(id, { content: "Say hello", model: "groq:ok-model" });
    const events = parseSse(res.body);
    expect(events[0]).toMatchObject({ type: "saved" });
    expect(events.at(-1)?.type).toBe("done");

    const d = await detail(id);
    expect(d.conversation.title).toBe("Say hello");
    expect(d.conversation.modelRef).toBe("groq:ok-model");
    expect(d.messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ["user", "Say hello", "complete"],
      ["assistant", "Hello world", "complete"],
    ]);
    expect(d.messages[1]).toMatchObject({ modelRef: "groq:ok-model", inputTokens: 7, outputTokens: 3 });
  });

  it("records failed answers honestly instead of dropping them", async () => {
    const id = await create();
    await replyTo(id, { content: "hi", model: "groq:bad-key", allowFallback: false });
    const d = await detail(id);
    expect(d.messages.at(-1)).toMatchObject({ role: "assistant", status: "error", errorCode: "authentication", content: "" });
  });

  it("regenerates by replacing the chosen answer", async () => {
    const id = await create();
    await replyTo(id, { content: "first", model: "groq:ok-model" });
    const before = await detail(id);
    const answer = before.messages.at(-1);
    await replyTo(id, { content: "ignored", model: "groq:ok-model", regenerateFrom: answer?.id });
    const after = await detail(id);
    expect(after.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(after.messages[1]?.id).not.toBe(answer?.id);
  });

  it("edits an earlier message: replaces it and everything after, then answers again", async () => {
    const id = await create();
    await replyTo(id, { content: "first question", model: "groq:ok-model" });
    await replyTo(id, { content: "second question", model: "groq:ok-model" });
    const before = await detail(id);
    expect(before.messages).toHaveLength(4);
    const first = before.messages[0]!;
    await replyTo(id, { content: "better first question", model: "groq:ok-model", editFrom: first.id });
    const after = await detail(id);
    expect(after.messages.map((m) => [m.role, m.role === "user" ? m.content : ""])).toEqual([
      ["user", "better first question"],
      ["assistant", ""],
    ]);
    expect(after.messages[0]?.id).not.toBe(first.id);
    // Only user messages can be edited, and only in this conversation.
    const answer = after.messages[1]!;
    expect((await replyTo(id, { content: "x", model: "groq:ok-model", editFrom: answer.id })).statusCode).toBe(404);
    expect((await replyTo(id, { content: "x", model: "groq:ok-model", editFrom: "msg_nope" })).statusCode).toBe(404);
    expect((await replyTo(id, { content: "x", model: "groq:ok-model", editFrom: first.id, regenerateFrom: answer.id })).statusCode).toBe(400);
  });

  it("renames, pins, lists pinned first, and deletes", async () => {
    const a = await create();
    const b = await create();
    const patch = await ctx.app.inject({ method: "PATCH", url: `/v1/conversations/${a}`, headers: auth(), payload: { title: "Pinned", pinned: true } });
    expect(patch.statusCode).toBe(200);
    const list = ConversationListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/conversations", headers: auth() })).json());
    expect(list.conversations[0]).toMatchObject({ id: a, title: "Pinned", pinned: true });
    expect(list.conversations.map((c) => c.id)).toContain(b);

    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/conversations/${a}`, headers: auth() })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${a}`, headers: auth() })).statusCode).toBe(404);
  });

  it("keeps conversations private to their owner", async () => {
    const id = await create();
    const other = AuthResponseSchema.parse(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/v1/auth/register",
          payload: { email: "intruder@example.com", password: "a-strong-password-2", device: { name: "t", platform: "web" } },
        })
      ).json(),
    ).tokens.accessToken;
    const h = { authorization: `Bearer ${other}` };
    expect((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: h })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/conversations/${id}`, headers: h })).statusCode).toBe(404);
    const r = await ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: h, payload: { content: "x", model: "groq:ok-model" } });
    expect(r.statusCode).toBe(404);
    const list = ConversationListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/conversations", headers: h })).json());
    expect(list.conversations).toEqual([]);
    const search = await ctx.app.inject({ method: "GET", url: "/v1/conversations?q=Hello", headers: h });
    expect(ConversationListResponseSchema.parse(search.json()).conversations).toEqual([]);
  });

  it("searches titles and message text, with a snippet and literal wildcards", async () => {
    const id = await create();
    await replyTo(id, { content: "Explain the zebra-crossing algorithm in detail", model: "groq:ok-model" });
    const find = async (q: string) =>
      ConversationListResponseSchema.parse(
        (await ctx.app.inject({ method: "GET", url: `/v1/conversations?q=${encodeURIComponent(q)}`, headers: auth() })).json(),
      ).conversations;

    const byMessage = await find("ZEBRA-cross");
    expect(byMessage.map((c) => c.id)).toEqual([id]);
    expect(byMessage[0]?.snippet).toContain("zebra-crossing");
    // The fake provider always answers "Hello world": assistant text is searchable too.
    expect((await find("hello world")).some((c) => c.id === id)).toBe(true);
    expect(await find("%")).toEqual([]);
    expect(await find("zebra_crossing")).toEqual([]);
    const tooLong = await ctx.app.inject({ method: "GET", url: `/v1/conversations?q=${"x".repeat(201)}`, headers: auth() });
    expect(tooLong.statusCode).toBe(400);
  });

  it("escapes LIKE wildcards and builds readable snippets", () => {
    // Input: 50%_off\   Output: %50\%\_off\\%
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
    const long = `${"a ".repeat(100)}needle${" b".repeat(100)}`;
    const snip = snippetAround(long, "NEEDLE", 10);
    expect(snip.startsWith("…")).toBe(true);
    expect(snip.endsWith("…")).toBe(true);
    expect(snip).toContain("needle");
  });
});
