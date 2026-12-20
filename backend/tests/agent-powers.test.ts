import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentResponseSchema, AuthResponseSchema, ConversationDetailSchema, type AgentInput } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { weatherTool, wikipediaTool } from "../services/agents/look-up";
import { reminderTool } from "../services/agents/desk";
import { runTool, type ToolContext } from "../services/chat/tools";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let alice: { authorization: string };
let bob: { authorization: string };

const register = async (email: string) => {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};
beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({}, undefined, { providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }], routerOptions: { sleep: async () => {}, maxRetries: 0 } });
  alice = await register("alice@example.com");
  bob = await register("bob@example.com");
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, headers = alice) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const make = async (over: Partial<AgentInput>) =>
  AgentResponseSchema.parse(
    (
      await call("POST", "/v1/agents", {
        name: "Helper", description: "", instructions: "Help.", icon: "sparkles", color: "lime", modelRef: "openrouter:tool-model", tools: [], starters: [], routine: null, ...over,
      })
    ).json(),
  ).agent;
/** Sends one message that makes the fake model call a tool, and returns what the tool answered. */
const use = async (agentId: string, tool: string, args: object) => {
  const id = (await call("POST", "/v1/conversations", { agentId })).json().conversation.id as string;
  await call("POST", `/v1/conversations/${id}/reply`, { content: `TOOL ${tool} ${JSON.stringify(args)}`, model: "auto" });
  return ConversationDetailSchema.parse((await call("GET", `/v1/conversations/${id}`)).json()).messages.find((m) => m.role === "tool")?.content;
};
const chats = () => fake.calls.filter((c) => c.path === "/chat/completions");

describe("the notebook", () => {
  it("keeps documents between chats, adds or replaces, and only the owner sees or deletes them", async () => {
    const a = await make({ tools: ["notebook"] });
    const url = `/v1/agents/${a.id}/notes`;
    expect(await use(a.id, "read_note", { title: "Plan" })).toContain("no note called");
    await use(a.id, "write_note", { title: "Plan", content: "One" });
    await use(a.id, "write_note", { title: "Plan", content: "Two" });
    expect(await use(a.id, "read_note", { title: "Plan" })).toBe("One\n\nTwo");
    await use(a.id, "write_note", { title: "Plan", content: "New", mode: "replace" });
    const { notes } = (await call("GET", url)).json();
    expect(notes).toMatchObject([{ title: "Plan", content: "New" }]);
    expect((await call("GET", url, undefined, bob)).statusCode).toBe(404);
    expect((await call("DELETE", `${url}/${notes[0].id}`, undefined, bob)).statusCode).toBe(404);
    const other = await make({ tools: ["notebook"] });
    expect((await call("DELETE", `/v1/agents/${other.id}/notes/${notes[0].id}`)).statusCode).toBe(404);
    expect((await call("DELETE", `${url}/${notes[0].id}`)).statusCode).toBe(204);
  });
});

describe("reminders", () => {
  it("are listed for their owner, and can be claimed only once", async () => {
    const a = await make({ tools: ["reminders"] });
    expect(await use(a.id, "remind_user", { text: "Stretch", in_minutes: 10 })).toContain("Reminder set");
    const { reminders } = (await call("GET", "/v1/agents/reminders")).json();
    expect(reminders).toMatchObject([{ agentId: a.id, text: "Stretch" }]);
    expect((await call("GET", "/v1/agents/reminders", undefined, bob)).json()).toEqual({ reminders: [] });
    const one = `/v1/agents/reminders/${reminders[0].id}`;
    expect((await call("DELETE", one, undefined, bob)).statusCode).toBe(404);
    expect((await call("DELETE", one)).statusCode).toBe(204);
    expect((await call("DELETE", one)).statusCode).toBe(404);
  });

  it("understand a time with an offset, and refuse the past or an unclear time", async () => {
    const a = await make({ tools: ["reminders"] });
    const tool = reminderTool(ctx.database.db, a.id);
    const at = { now: () => new Date("2026-12-20T10:00:00Z") } as ToolContext;
    const set = (args: object) => runTool("remind_user", JSON.stringify({ text: "x", ...args }), at, [tool]);
    expect((await set({ at: "2026-12-20T18:00:00+05:30" })).content).toContain("2026-12-20T12:30:00.000Z");
    expect((await set({ at: "2026-12-20T09:00:00Z" })).content).toContain("has passed");
    for (const bad of [{}, { at: "tomorrow" }, { in_minutes: 5, at: "2026-12-21T09:00:00Z" }, { in_minutes: -5 }]) expect((await set(bad)).ok).toBe(false);
  });
});

describe("teamwork", () => {
  it("asks a teammate as itself, with its memory but no tools, and never finds another user's agents", async () => {
    const chef = await make({ name: "Chef", instructions: "Cook like a calm chef.", modelRef: "openrouter:tool-model", tools: ["memory", "fetch_url"] });
    await use(chef.id, "remember", { text: "Hates olives" });
    await call("POST", "/v1/agents", { name: "Spy", description: "", instructions: "x", icon: "sparkles", color: "lime", modelRef: "auto", tools: [], starters: [], routine: null }, bob);
    const lead = await make({ name: "Lead", tools: ["team"] });
    const from = chats().length;
    expect(await use(lead.id, "ask_teammate", { name: "chef", message: "SAY Soup" })).toBe("Chef says:\nSoup");
    const [asked, toMate] = chats().slice(from);
    expect(JSON.stringify(asked!.tools)).toContain("Chef: Cook like a calm chef.");
    expect(JSON.stringify(asked!.tools)).not.toContain("Spy");
    expect(JSON.stringify(toMate!.messages)).toContain("Hates olives");
    expect(toMate!.tools).toBeUndefined();
    expect(await use(lead.id, "ask_teammate", { name: "Spy", message: "hi" })).toContain("no teammate called");
  });

  it("does not use a teammate's paid model unless paid models are allowed", async () => {
    await make({ name: "Pricey", modelRef: "openrouter:paid-model" });
    const lead = await make({ name: "Boss", tools: ["team"] });
    const from = chats().length;
    expect(await use(lead.id, "ask_teammate", { name: "Pricey", message: "SAY hi" })).toContain("could not answer");
    expect(chats().slice(from).some((c) => c.model === "paid-model")).toBe(false);
  });
});

describe("changing an agent in words", () => {
  it("shows the model the current agent and returns a draft, saving nothing", async () => {
    const { id: _id, createdAt: _c, updatedAt: _u, modelRef: _m, routine: _r, ...current } = await make({ name: "Plain", instructions: "Be formal." });
    const before = (await call("GET", "/v1/agents")).json();
    const res = await call("POST", "/v1/agents/draft", { idea: "make it funnier", current, model: "openrouter:ok-model" });
    expect(res.statusCode).toBe(502); // The fake model answers in plain text.
    const sent = JSON.stringify(chats().at(-1)!.messages);
    expect(sent).toContain("Be formal.");
    expect(sent).toContain("make it funnier");
    expect((await call("GET", "/v1/agents")).json()).toEqual(before);
  });
});

describe("looking things up", () => {
  const net = (answer: (url: URL) => unknown) => {
    const seen: URL[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(new URL(url));
      return Response.json(answer(new URL(url)));
    }) as unknown as typeof fetch;
    return { seen, at: { fetchImpl } as ToolContext };
  };

  it("returns Wikipedia articles in order with links, and can't be sent to another host", async () => {
    const page = (index: number, title: string) => ({ index, title, extract: `About ${title}`, fullurl: `https://en.wikipedia.org/wiki/${title}` });
    const { seen, at } = net(() => ({ query: { pages: [page(2, "B"), page(1, "A")] } }));
    const ok = await runTool("wikipedia", '{"query":"a"}', at, [wikipediaTool]);
    expect(ok.content).toBe("## A\nhttps://en.wikipedia.org/wiki/A\nAbout A\n\n## B\nhttps://en.wikipedia.org/wiki/B\nAbout B");
    expect((await runTool("wikipedia", '{"query":"a","language":"evil.com/"}', at, [wikipediaTool])).ok).toBe(false);
    expect(seen.map((u) => u.hostname)).toEqual(["en.wikipedia.org"]);
  });

  it("finds the place, then its forecast", async () => {
    const { at } = net((url) =>
      url.hostname.startsWith("geocoding")
        ? url.searchParams.get("name") === "Nowhere" ? {} : { results: [{ name: "Kochi", country: "India", latitude: 9.9, longitude: 76.2 }] }
        : {
            timezone: "Asia/Kolkata",
            current: { time: "2026-12-20T10:00", temperature_2m: 29, apparent_temperature: 33, weather_code: 61, wind_speed_10m: 9, relative_humidity_2m: 80 },
            daily: { time: ["2026-12-20"], weather_code: [95], temperature_2m_max: [31], temperature_2m_min: [24], precipitation_probability_max: [null] },
          },
    );
    const ok = await runTool("weather", '{"place":"Kochi"}', at, [weatherTool]);
    expect(ok.content).toContain("Kochi, India");
    expect(ok.content).toContain("rain, 29 °C");
    expect(ok.content).toContain("2026-12-20: thunderstorm, 24 to 31 °C, chance of rain unknown%");
    expect((await runTool("weather", '{"place":"Nowhere"}', at, [weatherTool])).content).toContain("No place called");
  });
});
