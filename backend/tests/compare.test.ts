import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, CompareStreamEventSchema, ConversationDetailSchema, type CompareStreamEvent } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let token: string;

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({}, undefined, {
    providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: "compare@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  token = AuthResponseSchema.parse(res.json()).tokens.accessToken;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const auth = () => ({ authorization: `Bearer ${token}` });
const compare = (payload: object) => ctx.app.inject({ method: "POST", url: "/v1/chat/compare", headers: auth(), payload });
const events = (body: string): CompareStreamEvent[] =>
  body
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => CompareStreamEventSchema.parse(JSON.parse(b.slice(6))));
const laneText = (ev: CompareStreamEvent[], lane: number) =>
  ev
    .filter((e) => e.type === "lane" && e.lane === lane && e.event.type === "delta")
    .map((e) => (e.type === "lane" && e.event.type === "delta" ? e.event.text : ""))
    .join("");

describe("model comparison", () => {
  it("streams every model side by side, including an explicitly chosen paid model", async () => {
    const before = fake.calls.length;
    const res = await compare({ prompt: "Say hello", models: ["openrouter:ok-model", "openrouter:paid-model"], instructions: "Be brief" });
    expect(res.statusCode).toBe(200);
    const ev = events(res.body);
    expect(laneText(ev, 0)).toBe("Hello world");
    expect(laneText(ev, 1)).toBe("Hello world");
    for (const lane of [0, 1]) {
      expect(ev.some((e) => e.type === "lane" && e.lane === lane && e.event.type === "route")).toBe(true);
      expect(ev.some((e) => e.type === "lane" && e.lane === lane && e.event.type === "done")).toBe(true);
    }
    expect(ev.at(-1)).toEqual({ type: "compare_done" });
    const sent = fake.calls.slice(before).filter((c) => c.path === "/chat/completions");
    expect(sent.map((c) => c.model).sort()).toEqual(["ok-model", "paid-model"]);
    expect(sent[0]?.messages?.[0]).toEqual({ role: "system", content: "Be brief" });
  });

  it("keeps the other answers when one model fails, and never swaps in another model", async () => {
    const ev = events((await compare({ prompt: "x", models: ["openrouter:ok-model", "openrouter:server-error"] })).body);
    expect(laneText(ev, 0)).toBe("Hello world");
    expect(ev.find((e) => e.type === "lane" && e.lane === 1 && e.event.type === "error")).toBeDefined();
    const routes = ev.filter((e) => e.type === "lane" && e.lane === 1 && e.event.type === "route");
    expect(routes).toHaveLength(1);
    expect(ev.at(-1)).toEqual({ type: "compare_done" });
  });

  it("validates the request", async () => {
    expect((await compare({ prompt: "x", models: ["openrouter:ok-model"] })).statusCode).toBe(400);
    expect((await compare({ prompt: "x", models: ["openrouter:ok-model", "openrouter:ok-model"] })).statusCode).toBe(400);
    expect((await compare({ prompt: "x", models: ["auto", "openrouter:ok-model"] })).statusCode).toBe(400);
    expect((await compare({ prompt: "", models: ["openrouter:ok-model", "openrouter:paid-model"] })).statusCode).toBe(400);
    expect((await compare({ prompt: "x", models: ["openrouter:ok-model", "openrouter:nope"] })).statusCode).toBe(404);
    const anon = await ctx.app.inject({ method: "POST", url: "/v1/chat/compare", payload: { prompt: "x", models: ["a:b", "c:d"] } });
    expect(anon.statusCode).toBe(401);
  });

  it("keeps a chosen answer as a new conversation", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/conversations",
      headers: auth(),
      payload: { seed: { user: "Explain TLS in one line", assistant: "Encryption for data in transit.", modelRef: "openrouter:ok-model" } },
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().conversation.id as string;
    const detail = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: auth() })).json());
    expect(detail.conversation.title).toBe("Explain TLS in one line");
    expect(detail.messages.map((m) => [m.role, m.content, m.modelRef])).toEqual([
      ["user", "Explain TLS in one line", null],
      ["assistant", "Encryption for data in transit.", "openrouter:ok-model"],
    ]);
  });
});
