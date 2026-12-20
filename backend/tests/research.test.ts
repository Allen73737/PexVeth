import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ChatStreamEventSchema, ConversationDetailSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { parseQueries } from "../services/research/research";
import { chooseSearch } from "../services/research/search";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let auth: { authorization: string };
const searched: string[] = [];
const fetchImpl = (async (url: string) => {
  searched.push(url);
  const q = new URL(url).searchParams.get("srsearch") ?? "";
  if (q.includes("nothing")) return Response.json({ query: { search: [] } });
  return Response.json({ query: { search: [{ title: "Kochi", snippet: "A <b>port</b> city" }, { title: "Broken page", snippet: "" }] } });
}) as unknown as typeof fetch;
const fetchPage = async (url: string) => {
  if (url.includes("Broken")) throw new Error("404");
  return "Kochi is a major port city on the Malabar Coast of India. ".repeat(3) + "Unrelated text about cricket. ".repeat(60);
};

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({}, undefined, { providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }], routerOptions: { sleep: async () => {}, maxRetries: 0 }, fetchImpl, fetchPage });
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "r@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  auth = { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const ask = async (content: string) => {
  const id = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth, payload: {} })).json().conversation.id as string;
  const res = await ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: auth, payload: { content, model: "openrouter:ok-model", research: true } });
  const events = res.body.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => ChatStreamEventSchema.parse(JSON.parse(b.slice(6))));
  const stored = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: auth })).json());
  return { events, stored, sent: fake.calls.filter((c) => c.path === "/chat/completions").at(-1)! };
};

describe("research", () => {
  it("searches, reads the pages that open, numbers them, and stores the sources with the answer", async () => {
    const { events, stored, sent } = await ask("What is Kochi known for?");
    expect(events.filter((e) => e.type === "research").map((e) => (e as { step: string }).step)).toEqual([
      "Choosing what to search for",
      "Searching Wikipedia for “What is Kochi known for?”",
      "Reading 2 pages",
    ]);
    expect(events.find((e) => e.type === "citations")).toEqual({ type: "citations", citations: [{ n: 1, title: "Kochi", url: "https://en.wikipedia.org/wiki/Kochi" }] });
    const context = JSON.stringify(sent.messages);
    expect(context).toContain("[1] Kochi");
    expect(context).toContain("port city on the Malabar Coast");
    expect(context).not.toContain("Broken page");
    expect(stored.messages.at(-1)).toMatchObject({ role: "assistant", content: "Hello world", citations: [{ n: 1, url: "https://en.wikipedia.org/wiki/Kochi" }] });
  });

  it("says so when it finds nothing, and still answers", async () => {
    const { events, stored } = await ask("nothing at all");
    expect(events.some((e) => e.type === "research" && e.step.startsWith("Found nothing"))).toBe(true);
    expect(stored.messages.at(-1)).toMatchObject({ content: "Hello world", citations: null });
  });

  it("takes up to three queries from the model, or falls back to the question", () => {
    expect(parseQueries('Sure: ["a", "b", "a", "c", "d"]', "q")).toEqual(["a", "b", "c"]);
    expect(parseQueries("no list", "  the   question ")).toEqual(["the question"]);
    expect(parseQueries("[1, null]", "q")).toEqual(["q"]);
  });

  it("uses the user's own search key when there is one", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const net = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return url.includes("brave") ? Response.json({ web: { results: [{ title: "T", url: "https://t.example", description: "<b>d</b>" }] } }) : Response.json({ results: [{ title: "U", url: "https://u.example", content: "c" }] });
    }) as unknown as typeof fetch;
    const signal = new AbortController().signal;
    const brave = chooseSearch({ brave: "bk", tavily: "tk" }, net);
    expect([brave.engine, await brave("x y", signal)]).toEqual(["Brave Search", [{ title: "T", url: "https://t.example", snippet: "d" }]]);
    expect(new Headers(calls[0]!.init.headers).get("x-subscription-token")).toBe("bk");
    expect(calls[0]!.url).toContain("q=x+y");
    const tavily = chooseSearch({ tavily: "tk" }, net);
    expect(await tavily("x", signal)).toEqual([{ title: "U", url: "https://u.example", snippet: "c" }]);
    expect(new Headers(calls[1]!.init.headers).get("authorization")).toBe("Bearer tk");
    expect(chooseSearch({}, net).engine).toBe("Wikipedia");
  });
});
