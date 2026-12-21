import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AgentResponseSchema,
  AuthResponseSchema,
  ChatStreamEventSchema,
  ConversationDetailSchema,
  CreateApiKeyResponseSchema,
  ProjectResponseSchema,
  type ChatStreamEvent,
} from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { extractThinkBlocks, ThinkStreamParser } from "../providers/think-parser";
import { GatewayResponseCache } from "../services/api-key-management/cache";
import { research } from "../services/research/research";
import type { Search } from "../services/research/search";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let token: string;
let apiKey: string;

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
  const reg = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email: "overpower@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  token = AuthResponseSchema.parse(reg.json()).tokens.accessToken;
  const keyRes = await ctx.app.inject({
    method: "POST",
    url: "/v1/api-keys",
    headers: { authorization: `Bearer ${token}` },
    payload: { name: "overpower-key", allowPaid: false },
  });
  apiKey = CreateApiKeyResponseSchema.parse(keyRes.json()).key;
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const auth = () => ({ authorization: `Bearer ${token}` });
const events = (body: string): ChatStreamEvent[] =>
  body
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => ChatStreamEventSchema.parse(JSON.parse(b.slice(6))));

describe("ThinkStreamParser", () => {
  it("splits <think> blocks cleanly even when tags are split across chunks", () => {
    const p = new ThinkStreamParser();
    const parts = [
      ...p.push("<thi"),
      ...p.push("nk>\nstep 1\nstep 2</th"),
      ...p.push("ink>\nFinal answer!"),
      ...p.flush(),
    ];
    const reasoning = parts.filter((x) => x.kind === "reasoning").map((x) => x.text).join("");
    const delta = parts.filter((x) => x.kind === "delta").map((x) => x.text).join("");
    expect(reasoning).toBe("step 1\nstep 2");
    expect(delta).toBe("Final answer!");
  });

  it("extracts think blocks from complete text", () => {
    expect(extractThinkBlocks("<think>a + b</think>\n42")).toEqual({ reasoning: "a + b", content: "42" });
    expect(extractThinkBlocks("plain answer")).toEqual({ reasoning: "", content: "plain answer" });
  });
});

describe("chat reasoning persistence", () => {
  it("streams reasoning events separately and persists reasoning on the message", async () => {
    const convo = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth(), payload: {} })).json().conversation.id as string;
    const res = await ctx.app.inject({
      method: "POST",
      url: `/v1/conversations/${convo}/reply`,
      headers: auth(),
      payload: {
        model: "groq:ok-model",
        content: "SAY <think>check arithmetic</think>\nResult is 4.",
        reasoningEffort: "high",
      },
    });
    const ev = events(res.body);
    expect(ev.filter((e) => e.type === "reasoning").map((e) => (e as { text: string }).text).join("")).toBe("check arithmetic");
    expect(ev.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("")).toBe("Result is 4.");

    const detail = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${convo}`, headers: auth() })).json());
    const assistant = detail.messages.find((m) => m.role === "assistant");
    expect(assistant?.reasoning).toBe("check arithmetic");
    expect(assistant?.content).toBe("Result is 4.");
  });
});

describe("gateway smart routing & response cache", () => {
  it("routes smart profiles like pexveth-fast and caches responses when x-pexveth-cache is enabled", async () => {
    const before = fake.calls.filter((c) => c.path === "/chat/completions").length;
    const reqPayload = {
      model: "pexveth-fast",
      messages: [{ role: "user", content: "Return JSON" }],
      response_format: { type: "json_object" },
      reasoning_effort: "low",
    };

    const first = await ctx.app.inject({
      method: "POST",
      url: "/openai/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "x-pexveth-cache": "true" },
      payload: reqPayload,
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers["x-pexveth-cache"]).toBe("MISS");
    expect(fake.calls.filter((c) => c.path === "/chat/completions").length).toBe(before + 1);

    const second = await ctx.app.inject({
      method: "POST",
      url: "/openai/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "x-pexveth-cache": "true" },
      payload: reqPayload,
    });
    expect(second.statusCode).toBe(200);
    expect(second.headers["x-pexveth-cache"]).toBe("HIT");
    // No second provider call was made.
    expect(fake.calls.filter((c) => c.path === "/chat/completions").length).toBe(before + 1);
  });

  it("evicts oldest cache entries after maxEntries", () => {
    const cache = new GatewayResponseCache(2, 60_000);
    cache.set("a", { resolvedModel: "m", body: { n: 1 } });
    cache.set("b", { resolvedModel: "m", body: { n: 2 } });
    expect(cache.get("a")?.body.n).toBe(1);
    cache.set("c", { resolvedModel: "m", body: { n: 3 } });
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")?.body.n).toBe(1);
  });
});

describe("overpowered agent tools & parallel team", () => {
  it("supports read_chat, search_project, web_search, and parallel delegate_team", async () => {
    // 1. Seed a previous chat and a project with a document.
    const oldChat = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth(), payload: { title: "Alpha Roadmap" } })).json().conversation.id as string;
    await ctx.app.inject({ method: "POST", url: `/v1/conversations/${oldChat}/reply`, headers: auth(), payload: { model: "groq:ok-model", content: "SAY Milestone X ships Friday." } });

    const proj = ProjectResponseSchema.parse(
      (await ctx.app.inject({ method: "POST", url: "/v1/projects", headers: auth(), payload: { name: "Rocket", description: "Launch spec" } })).json(),
    ).project;
    await ctx.app.inject({
      method: "POST",
      url: `/v1/projects/${proj.id}/documents`,
      headers: auth(),
      payload: { kind: "file", name: "architecture.md", content: "Thruster fuel pressure must remain at 320 bar during ignition." },
    });

    const toolChat = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth(), payload: {} })).json().conversation.id as string;
    await ctx.app.inject({
      method: "POST",
      url: `/v1/conversations/${toolChat}/reply`,
      headers: auth(),
      payload: { model: "groq:tool-model", tools: true, content: `TOOL read_chat {"conversation_id":"${oldChat}"}` },
    });
    const afterReadChat = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${toolChat}`, headers: auth() })).json());
    expect(afterReadChat.messages.find((m) => m.role === "tool")?.content).toContain("Milestone X ships Friday.");

    await ctx.app.inject({
      method: "POST",
      url: `/v1/conversations/${toolChat}/reply`,
      headers: auth(),
      payload: { model: "groq:tool-model", tools: true, content: 'TOOL search_project {"project":"Rocket","query":"ignition pressure"}' },
    });
    const afterSearchProj = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${toolChat}`, headers: auth() })).json());
    expect(afterSearchProj.messages.filter((m) => m.role === "tool").at(-1)?.content).toContain("320 bar");

    // 2. Parallel team delegation.
    const mateA = AgentResponseSchema.parse(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/v1/agents",
          headers: auth(),
          payload: { name: "Analyst", description: "", instructions: "Analyze.", icon: "brain", color: "lime", modelRef: "groq:ok-model", tools: [], starters: [], routine: null },
        })
      ).json(),
    ).agent;
    const mateB = AgentResponseSchema.parse(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/v1/agents",
          headers: auth(),
          payload: { name: "Critic", description: "", instructions: "Critique.", icon: "shield", color: "coral", modelRef: "groq:ok-model", tools: [], starters: [], routine: null },
        })
      ).json(),
    ).agent;
    expect(mateA.id && mateB.id).toBeTruthy();

    const lead = AgentResponseSchema.parse(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/v1/agents",
          headers: auth(),
          payload: { name: "Commander", description: "", instructions: "Lead.", icon: "sparkles", color: "gold", modelRef: "groq:tool-model", tools: ["delegate_team"], starters: [], routine: null },
        })
      ).json(),
    ).agent;

    const leadChat = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth(), payload: { agentId: lead.id } })).json().conversation.id as string;
    await ctx.app.inject({
      method: "POST",
      url: `/v1/conversations/${leadChat}/reply`,
      headers: auth(),
      payload: {
        model: "auto",
        content: 'TOOL delegate_team {"tasks":[{"name":"Analyst","message":"SAY Pros: fast"},{"name":"Critic","message":"SAY Risk: heat"}]}',
      },
    });
    const leadDetail = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${leadChat}`, headers: auth() })).json());
    const teamResult = leadDetail.messages.find((m) => m.role === "tool")?.content ?? "";
    expect(teamResult).toContain("### Analyst");
    expect(teamResult).toContain("Pros: fast");
    expect(teamResult).toContain("### Critic");
    expect(teamResult).toContain("Risk: heat");
  });
});

describe("deep multi-round research", () => {
  it("conducts two search rounds when deep: true and deduplicates sources", async () => {
    const queriesSeen: string[] = [];
    const search: Search = Object.assign(
      async (q: string) => {
        queriesSeen.push(q);
        return queriesSeen.length === 1
          ? [{ title: "Overview", url: "https://example.com/1", snippet: "Overview facts" }]
          : [{ title: "Deep Detail", url: "https://example.com/2", snippet: "Deep follow-up facts" }];
      },
      { engine: "MockSearch" },
    );

    let stepCount = 0;
    const fakeRouter = {
      stream: async function* () {
        stepCount++;
        if (stepCount === 1) yield { type: "delta" as const, text: '["initial query"]' };
        else yield { type: "delta" as const, text: '["follow up query"]' };
      },
    };
    const steps: string[] = [];
    const res = await research("How does fusion work?", [{ role: "user", content: "How does fusion work?" }], {
      router: fakeRouter as never,
      route: { model: "auto", allowPaid: false, allowFallback: true },
      search,
      signal: new AbortController().signal,
      progress: (s) => steps.push(s),
      fetchPage: async (url) => (url.endsWith("/1") ? "Fusion merges light nuclei." : "Fusion tokamaks use magnetic confinement."),
      deep: true,
    });
    expect(queriesSeen).toEqual(["initial query", "follow up query"]);
    expect(res.citations.map((c) => c.url)).toEqual(["https://example.com/1", "https://example.com/2"]);
    expect(res.context?.content).toContain("magnetic confinement");
    expect(steps.some((s) => s.includes("Deep research"))).toBe(true);
  });
});
