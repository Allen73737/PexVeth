import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthResponseSchema,
  ChatStreamEventSchema,
  ConversationDetailSchema,
  CouncilStreamEventSchema,
  RouterMetricsResponseSchema,
  UserMemoryListResponseSchema,
  UserMemoryResponseSchema,
  type ChatStreamEvent,
  type CouncilStreamEvent,
} from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let alice: { authorization: string };
let bob: { authorization: string };

const register = async (email: string) => {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({
    id: "groq",
    displayName: "Fake Groq",
    locality: "cloud",
    baseUrl: fake.baseUrl,
    freeTier: "all",
  });
  ctx = await createTestContext({}, undefined, {
    providers: [{ id: "groq", displayName: "Fake Groq", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  alice = await register("apex-alice@example.com");
  bob = await register("apex-bob@example.com");
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const parseSse = <T>(body: string, parse: (v: unknown) => T): T[] =>
  body
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => parse(JSON.parse(b.slice(6))));

describe("Council Mode (Mixture-of-Agents)", () => {
  it("runs parallel drafts, anonymous peer critiques, and judge synthesis", async () => {
    const before = fake.calls.filter((c) => c.path === "/chat/completions").length;
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/chat/council",
      headers: alice,
      payload: {
        prompt: "SAY Draft answer",
        models: ["groq:ok-model", "groq:tool-model"],
        judgeModel: "groq:ok-model",
        critique: true,
      },
    });
    expect(res.statusCode).toBe(200);
    const events: CouncilStreamEvent[] = parseSse(res.body, (v) => CouncilStreamEventSchema.parse(v));

    expect(events.filter((e) => e.type === "stage").map((e) => e.stage)).toEqual(["drafting", "critiquing", "synthesizing"]);
    expect(events.filter((e) => e.type === "draft" && e.event.type === "delta").length).toBeGreaterThanOrEqual(2);
    expect(events.filter((e) => e.type === "critique" && e.event.type === "delta").length).toBeGreaterThanOrEqual(2);
    expect(events.filter((e) => e.type === "synthesis" && e.event.type === "delta").length).toBeGreaterThanOrEqual(1);
    expect(events.at(-1)?.type).toBe("council_done");

    // Verify 2 drafts + 2 critiques + 1 judge synthesis = 5 model calls.
    const calls = fake.calls.filter((c) => c.path === "/chat/completions").slice(before);
    expect(calls).toHaveLength(5);
    // Peer review prompts contain anonymized Draft A / Draft B labels.
    expect(JSON.stringify(calls[2]?.messages) + JSON.stringify(calls[3]?.messages)).toContain("Draft A");
    expect(JSON.stringify(calls[2]?.messages) + JSON.stringify(calls[3]?.messages)).toContain("Draft B");
    // Synthesizer receives both drafts and peer critiques.
    expect(JSON.stringify(calls[4]?.messages)).toContain("Peer critiques");
  });
});

describe("Verify & Refine mode", () => {
  it("runs draft -> critique -> refined answer and saves the trace in reasoning", async () => {
    const convo = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: alice, payload: {} })).json().conversation.id as string;
    const before = fake.calls.filter((c) => c.path === "/chat/completions").length;
    const res = await ctx.app.inject({
      method: "POST",
      url: `/v1/conversations/${convo}/reply`,
      headers: alice,
      payload: { model: "groq:ok-model", content: "SAY Final polished output", verify: true },
    });
    expect(res.statusCode).toBe(200);
    const events: ChatStreamEvent[] = parseSse(res.body, (v) => ChatStreamEventSchema.parse(v));
    expect(events.some((e) => e.type === "research" && e.step.includes("Verify: drafting"))).toBe(true);
    expect(events.some((e) => e.type === "research" && e.step.includes("adversarial critique"))).toBe(true);
    expect(events.some((e) => e.type === "reasoning" && e.text.includes("=== Initial Draft ==="))).toBe(true);

    const calls = fake.calls.filter((c) => c.path === "/chat/completions").slice(before);
    expect(calls).toHaveLength(3);

    const detail = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${convo}`, headers: alice })).json());
    const assistant = detail.messages.find((m) => m.role === "assistant");
    expect(assistant?.reasoning).toContain("=== Verification Critique ===");
  });
});

describe("Universal Cross-Model Memory Vault", () => {
  it("supports CRUD with owner isolation and injects enabled memories into chats", async () => {
    const created = await ctx.app.inject({
      method: "POST",
      url: "/v1/memories",
      headers: alice,
      payload: { category: "stack", content: "Always use Rust and strict TypeScript" },
    });
    expect(created.statusCode).toBe(201);
    const mem = UserMemoryResponseSchema.parse(created.json()).memory;

    // Owner isolation: Bob cannot see, edit, or delete Alice's memories.
    expect(UserMemoryListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/memories", headers: bob })).json()).memories).toHaveLength(0);
    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/memories/${mem.id}`, headers: bob })).statusCode).toBe(404);

    // Enabled memory is injected automatically into Chat.
    const convo = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: alice, payload: {} })).json().conversation.id as string;
    const beforeOn = fake.calls.filter((c) => c.path === "/chat/completions").length;
    await ctx.app.inject({ method: "POST", url: `/v1/conversations/${convo}/reply`, headers: alice, payload: { model: "groq:ok-model", content: "SAY ok" } });
    expect(JSON.stringify(fake.calls.filter((c) => c.path === "/chat/completions").slice(beforeOn)[0]?.messages)).toContain("Always use Rust and strict TypeScript");

    // Disabled memory is excluded.
    await ctx.app.inject({ method: "PATCH", url: `/v1/memories/${mem.id}`, headers: alice, payload: { enabled: false } });
    const beforeOff = fake.calls.filter((c) => c.path === "/chat/completions").length;
    await ctx.app.inject({ method: "POST", url: `/v1/conversations/${convo}/reply`, headers: alice, payload: { model: "groq:ok-model", content: "SAY ok" } });
    expect(JSON.stringify(fake.calls.filter((c) => c.path === "/chat/completions").slice(beforeOff)[0]?.messages)).not.toContain("Always use Rust and strict TypeScript");

    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/memories/${mem.id}`, headers: alice })).statusCode).toBe(204);
  });
});

describe("Adaptive Router telemetry", () => {
  it("reports real observed successes and latency via GET /v1/router/metrics", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/v1/router/metrics", headers: alice });
    expect(res.statusCode).toBe(200);
    const { metrics } = RouterMetricsResponseSchema.parse(res.json());
    const okMetric = metrics.find((m) => m.model === "groq:ok-model");
    expect(okMetric).toBeTruthy();
    expect(okMetric!.successes).toBeGreaterThanOrEqual(1);
    expect(okMetric!.avgLatencyMs).not.toBeNull();
  });
});
