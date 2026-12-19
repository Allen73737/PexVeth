import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentResponseSchema, AuthResponseSchema, ConversationDetailSchema, type Agent, type AgentInput } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { ProviderRegistry } from "../providers/registry";
import { ChatRouter } from "../providers/router";
import { RoutineRunner } from "../services/agents/routines";
import { AgentService, nextRun, parseDraft } from "../services/agents/service";
import { ConversationService } from "../services/chat/service";
import { McpService } from "../services/extensions/mcp/service";
import { ProjectService } from "../services/project-management/service";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let alice: { authorization: string };
let bob: { authorization: string };
const routerOptions = { sleep: async () => {}, maxRetries: 0 };
let providers: ConstructorParameters<typeof ProviderRegistry>[0];

const register = async (email: string) => {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  providers = [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }];
  ctx = await createTestContext({}, undefined, { providers, routerOptions });
  alice = await register("alice@example.com");
  bob = await register("bob@example.com");
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, headers = alice) =>
  ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

const input = (over: Partial<AgentInput> = {}): AgentInput => ({
  name: "Coach",
  description: "",
  instructions: "Speak like a calm running coach.",
  icon: "dumbbell",
  color: "lime",
  modelRef: "openrouter:tool-model",
  tools: ["memory"],
  starters: [],
  routine: null,
  ...over,
});
const make = async (over?: Partial<AgentInput>): Promise<Agent> => AgentResponseSchema.parse((await call("POST", "/v1/agents", input(over))).json()).agent;
const chatWith = async (agentId: string) => (await call("POST", "/v1/conversations", { agentId })).json().conversation.id as string;
const detail = async (id: string) => ConversationDetailSchema.parse((await call("GET", `/v1/conversations/${id}`)).json());
const lastCall = () => fake.calls.filter((c) => c.path === "/chat/completions").at(-1)!;

describe("drafting", () => {
  it("turns a model's JSON into a draft and saves nothing", async () => {
    const said = `SAY Here you go:\n${JSON.stringify({ name: "Chef", instructions: "Cook well.", icon: "nonsense", tools: ["memory", "rm -rf"], starters: ["Dinner?", 5] })}`;
    const res = await call("POST", "/v1/agents/draft", { idea: said, model: "openrouter:ok-model" });
    expect(res.json().draft).toEqual({ name: "Chef", description: "", instructions: "Cook well.", icon: "sparkles", color: "lime", tools: ["memory"], starters: ["Dinner?"] });
    expect((await call("GET", "/v1/agents")).json().agents).toEqual([]);
  });

  it("reports an unusable answer instead of inventing an agent", async () => {
    expect((await call("POST", "/v1/agents/draft", { idea: "a chef", model: "openrouter:ok-model" })).statusCode).toBe(502);
    expect(parseDraft("no json")).toBeNull();
    expect(parseDraft('{"name":"x"}')).toBeNull();
  });
});

describe("chatting with an agent", () => {
  it("uses the agent's persona, model and tools only, and remembers across chats", async () => {
    const agent = await make();
    const first = await chatWith(agent.id);
    // The request asks for another model and no tools; the agent's own settings win.
    await call("POST", `/v1/conversations/${first}/reply`, { content: 'TOOL remember {"text":"Runs on Sundays"}', model: "openrouter:ok-model" });
    const sent = lastCall();
    expect(sent.model).toBe("tool-model");
    expect(sent.tools?.map((t) => t.function.name)).toEqual(["remember", "forget"]);
    expect(JSON.stringify(sent.messages)).toContain("calm running coach");

    const { memories } = (await call("GET", `/v1/agents/${agent.id}/memories`)).json();
    expect(memories).toMatchObject([{ content: "Runs on Sundays" }]);
    const second = await chatWith(agent.id);
    await call("POST", `/v1/conversations/${second}/reply`, { content: "SAY ok", model: "auto" });
    expect(JSON.stringify(lastCall().messages)).toContain("- Runs on Sundays");

    expect((await call("DELETE", `/v1/agents/${agent.id}/memories/${memories[0].id}`)).statusCode).toBe(204);
    expect((await call("GET", `/v1/agents/${agent.id}/memories`)).json().memories).toEqual([]);
  });

  it("still pauses for approval, and can't run a tool the agent wasn't given", async () => {
    const web = await chatWith((await make({ tools: ["fetch_url"] })).id);
    await call("POST", `/v1/conversations/${web}/reply`, { content: 'TOOL fetch_url {"url":"https://example.com"}', model: "auto" });
    expect((await detail(web)).messages.at(-1)?.status).toBe("awaiting_approval");

    const plain = await chatWith((await make({ tools: ["calculate"] })).id);
    await call("POST", `/v1/conversations/${plain}/reply`, { content: "TOOL list_projects {}", model: "auto" });
    expect((await detail(plain)).messages.find((m) => m.role === "tool")?.content).toContain("no tool named");
  });

  it("works with no tools, and its chats survive deleting it", async () => {
    const agent = await make({ tools: [], modelRef: "openrouter:ok-model" });
    const id = await chatWith(agent.id);
    await call("POST", `/v1/conversations/${id}/reply`, { content: "hi", model: "auto" });
    expect(lastCall().tools).toBeUndefined();
    expect((await call("DELETE", `/v1/agents/${agent.id}`)).statusCode).toBe(204);
    const kept = await detail(id);
    expect(kept.conversation.agentId).toBeNull();
    expect(kept.messages).toHaveLength(2);
    expect((await call("POST", `/v1/conversations/${id}/reply`, { content: "still here?", model: "openrouter:ok-model" })).statusCode).toBe(200);
  });

  it("keeps agents private to their owner", async () => {
    const agent = await make();
    expect((await call("GET", "/v1/agents", undefined, bob)).json().agents).toEqual([]);
    expect((await call("PATCH", `/v1/agents/${agent.id}`, { name: "x" }, bob)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/agents/${agent.id}`, undefined, bob)).statusCode).toBe(404);
    expect((await call("GET", `/v1/agents/${agent.id}/memories`, undefined, bob)).statusCode).toBe(404);
    expect((await call("POST", "/v1/conversations", { agentId: agent.id }, bob)).statusCode).toBe(404);
  });
});

describe("routines", () => {
  it("collapses missed runs into one and stays on its schedule", () => {
    const from = new Date("2026-12-01T08:00:00Z");
    expect(nextRun(from, 24, from).toISOString()).toBe("2026-12-02T08:00:00.000Z");
    expect(nextRun(from, 24, new Date("2026-12-05T09:30:00Z")).toISOString()).toBe("2026-12-06T08:00:00.000Z");
  });

  it("runs a due agent once as a normal chat, never on a paid model", async () => {
    const db = ctx.database.db;
    const agents = new AgentService(db, new McpService(db, false));
    const conversations = new ConversationService(db);
    const runner = new RoutineRunner({
      agents,
      conversations,
      projects: new ProjectService(db),
      router: new ChatRouter(new ProviderRegistry(providers), routerOptions),
      log: ctx.app.log,
    });
    const now = new Date("2026-12-05T09:00:00Z");
    const routine = { prompt: "SAY Good morning", everyHours: 24, nextAt: "2026-12-05T08:00:00.000Z" };
    const free = await make({ name: "Morning", modelRef: "openrouter:ok-model", tools: [], routine });
    const paid = await make({ name: "Pricey", modelRef: "openrouter:paid-model", tools: [], routine });
    const before = fake.calls.length;
    await runner.tick(now);
    await runner.tick(now);

    const all = (await call("GET", "/v1/conversations")).json().conversations as { id: string; agentId: string | null }[];
    const runs = all.filter((c) => c.agentId === free.id);
    expect(runs).toHaveLength(1);
    expect((await detail(runs[0]!.id)).messages.map((m) => m.content)).toEqual(["SAY Good morning", "Good morning"]);
    expect(fake.calls.slice(before).some((c) => c.model === "paid-model")).toBe(false);
    expect((await detail(all.find((c) => c.agentId === paid.id)!.id)).messages.at(-1)?.status).toBe("error");
    const listed = (await call("GET", "/v1/agents")).json().agents as Agent[];
    expect(listed.find((a) => a.id === free.id)?.routine?.nextAt).toBe("2026-12-06T08:00:00.000Z");
  });
});
