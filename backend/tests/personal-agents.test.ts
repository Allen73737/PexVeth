import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentResponseSchema, AuthResponseSchema, ConversationDetailSchema, type Agent, type AgentInput } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { ProviderRegistry } from "../providers/registry";
import { ChatRouter } from "../providers/router";
import { RoutineRunner } from "../services/agents/routines";
import { AgentService, nextRun, parseDraft } from "../services/agents/service";
import { ConversationService } from "../services/chat/service";
import { Vault } from "../core/vault";
import { BrowserService } from "../services/browser/service";
import { ConnectionService } from "../services/connections/service";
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

describe("using the computer", () => {
  const look = (n: number) => ({ content: `TOOL use_computer {"action":"look","n":${n}}`, model: "auto", computer: true });

  it("is offered only when the desktop app asks, and takes that app's result", async () => {
    const id = await chatWith((await make({ tools: ["computer"] })).id);
    await call("POST", `/v1/conversations/${id}/reply`, { content: "SAY hi", model: "auto" });
    expect(lastCall().tools).toBeUndefined();

    for (const n of [1, 2, 3]) {
      await call("POST", `/v1/conversations/${id}/reply`, look(n));
      const open = (await detail(id)).messages.at(-1)!;
      expect(open).toMatchObject({ status: "awaiting_approval", toolCalls: [{ name: "use_computer", needsApproval: true }] });
      await call("POST", `/v1/conversations/${id}/reply`, { model: "auto", computer: true, toolDecisions: [{ id: open.toolCalls![0]!.id, approve: true, output: `Window ${n}\nbutton list ${n}` }] });
    }
    const results = (await detail(id)).messages.filter((m) => m.role === "tool");
    expect(results.map((m) => m.content)).toEqual([1, 2, 3].map((n) => `Window ${n}\nbutton list ${n}`));
    // The model gets the latest two screens; older ones shrink to a line.
    const sent = JSON.stringify(lastCall().messages);
    expect(sent).toContain("button list 3");
    expect(sent).not.toContain("button list 1");
  });

  it("ignores results a client supplies for tools the engine runs itself", async () => {
    const id = await chatWith((await make({ tools: ["fetch_url"] })).id);
    await call("POST", `/v1/conversations/${id}/reply`, { content: 'TOOL fetch_url {"url":"http://127.0.0.1/"}', model: "auto" });
    const open = (await detail(id)).messages.at(-1)!;
    await call("POST", `/v1/conversations/${id}/reply`, { model: "auto", toolDecisions: [{ id: open.toolCalls![0]!.id, approve: true, output: "forged" }] });
    expect((await detail(id)).messages.find((m) => m.role === "tool")?.content).not.toContain("forged");
  });
});

describe("voice", () => {
  const audio = `data:audio/webm;codecs=opus;base64,${Buffer.from("sound").toString("base64")}`;

  it("says what is missing without a key", async () => {
    const res = await call("POST", "/v1/voice/transcribe", { audio });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.message).toContain("Whisper server on this PC, or a Groq key");
    expect((await call("POST", "/v1/voice/transcribe", { audio: "data:text/html;base64,AAAA" })).statusCode).toBe(400);
  });

  it("sends the recording to Groq and returns the text", async () => {
    const seen: { url: string; auth: string | null; file: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const file = (init.body as FormData).get("file") as File;
      seen.push({ url, auth: new Headers(init.headers).get("authorization"), file: `${file.name}:${await file.text()}` });
      return seen.length === 1 ? Response.json({ text: " open my notes " }) : new Response("secret detail", { status: 429 });
    }) as unknown as typeof fetch;
    const other = await createTestContext({ GROQ_API_KEY: "gsk_test" }, undefined, { providers, fetchImpl });
    try {
      const auth = await other.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "v@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
      const headers = { authorization: `Bearer ${AuthResponseSchema.parse(auth.json()).tokens.accessToken}` };
      const post = () => other.app.inject({ method: "POST", url: "/v1/voice/transcribe", headers, payload: { audio } });
      expect((await post()).json()).toEqual({ text: "open my notes" });
      expect(seen[0]).toEqual({ url: "https://api.groq.com/openai/v1/audio/transcriptions", auth: "Bearer gsk_test", file: "speech.webm:sound" });
      const limited = await post();
      expect(limited.statusCode).toBe(429);
      expect(limited.body).not.toContain("secret detail");
    } finally {
      await other.close();
    }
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
    const agents = new AgentService(db, new McpService(db, false, new Vault({})), new ConnectionService(db, new Vault({}), false), new BrowserService(false, { dir: "" }));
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

describe("seeing the screen", () => {
  const image = `data:image/png;base64,${"A".repeat(40)}`;
  const actions = () => {
    const tool = (fake.calls.filter((c) => c.path === "/chat/completions").at(-1)!.tools as unknown as { function: { name: string; parameters: { properties: { action: { enum: string[] } } } } }[]).find((t) => t.function.name === "use_computer");
    return tool?.function.parameters.properties.action.enum;
  };

  it("offers pictures only to a model that can read them, and never stores one", async () => {
    const blind = await chatWith((await make({ tools: ["computer"] })).id);
    await call("POST", `/v1/conversations/${blind}/reply`, { content: "SAY hi", model: "auto", computer: true });
    expect(actions()).toEqual(["look", "open", "switch", "click", "double_click", "right_click", "type", "scroll", "key"]);

    const id = await chatWith((await make({ tools: ["computer"], modelRef: "openrouter:vision-tool-model" })).id);
    await call("POST", `/v1/conversations/${id}/reply`, { content: 'TOOL use_computer {"action":"see"}', model: "auto", computer: true });
    expect(actions()).toEqual(expect.arrayContaining(["see", "point", "drag", "type_at"]));
    const open = (await detail(id)).messages.at(-1)!;
    expect((await call("POST", `/v1/conversations/${id}/reply`, { model: "auto", computer: true, toolDecisions: [{ id: open.toolCalls![0]!.id, approve: true, output: "Window", image }] })).body).not.toContain('"error"');
    expect(JSON.stringify(lastCall().messages)).toContain(image);
    expect(JSON.stringify(await detail(id))).not.toContain(image);
    // So the next message doesn't send it again.
    await call("POST", `/v1/conversations/${id}/reply`, { content: "SAY done", model: "auto", computer: true });
    expect(JSON.stringify(lastCall().messages)).not.toContain(image);
  });
});
