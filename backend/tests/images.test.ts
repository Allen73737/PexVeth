import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ConversationDetailSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let token: string;
// A 1×1 transparent PNG.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "groq", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "all" });
  ctx = await createTestContext({}, undefined, {
    providers: [{ id: "groq", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: "images@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  token = AuthResponseSchema.parse(res.json()).tokens.accessToken;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const auth = () => ({ authorization: `Bearer ${token}` });
const newChat = async () => (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth(), payload: {} })).json().conversation.id as string;
const reply = (id: string, payload: object) => ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: auth(), payload });

describe("images in chat", () => {
  it("sends images to a vision model as image parts and stores them with the message", async () => {
    const id = await newChat();
    const before = fake.calls.length;
    const res = await reply(id, { content: "What is in this picture?", images: [PNG], model: "groq:vision-model" });
    expect(res.statusCode).toBe(200);
    const sent = fake.calls.slice(before).find((c) => c.path === "/chat/completions");
    expect(sent?.model).toBe("vision-model");
    expect(sent?.messages?.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "text", text: "What is in this picture?" },
        { type: "image_url", image_url: { url: PNG } },
      ],
    });
    const detail = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: auth() })).json());
    expect(detail.messages[0]?.images).toEqual([PNG]);
  });

  it("routes Auto only to vision models, and refuses a model that cannot see", async () => {
    const id = await newChat();
    const before = fake.calls.length;
    expect((await reply(id, { content: "Describe", images: [PNG], model: "auto" })).statusCode).toBe(200);
    expect(fake.calls.slice(before).find((c) => c.path === "/chat/completions")?.model).toBe("vision-model");

    const refused = await reply(await newChat(), { content: "Describe", images: [PNG], model: "groq:ok-model" });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.message).toMatch(/can't read images/);
  });

  it("keeps later turns on vision models while the chat contains images", async () => {
    const id = await newChat();
    await reply(id, { content: "Look", images: [PNG], model: "groq:vision-model" });
    const later = await reply(id, { content: "And now?", model: "groq:ok-model" });
    expect(later.statusCode).toBe(400);
    expect(later.json().error.message).toMatch(/can't read images/);
    // Refused before anything was stored.
    const detail = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: auth() })).json());
    expect(detail.messages.map((m) => m.content)).not.toContain("And now?");
    expect((await reply(id, { content: "And now?", model: "auto" })).statusCode).toBe(200);
  });

  it("validates images", async () => {
    const id = await newChat();
    expect((await reply(id, { content: "x", images: ["https://example.com/a.png"], model: "groq:vision-model" })).statusCode).toBe(400);
    expect((await reply(id, { content: "x", images: ["data:image/svg+xml;base64,PHN2Zz4="], model: "groq:vision-model" })).statusCode).toBe(400);
    expect((await reply(id, { content: "x", images: [PNG, PNG, PNG, PNG, PNG], model: "groq:vision-model" })).statusCode).toBe(400);
    expect((await reply(id, { content: "", images: [PNG], model: "groq:vision-model" })).statusCode).toBe(200);
  });
});
