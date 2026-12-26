import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { tidy } from "../services/ai-router/complete";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";
import { createTestContext, type TestContext } from "./helpers";

let fake: FakeProvider;
let ctx: TestContext;
let headers: { authorization: string };
const asked: { url: string; body: { model: string; prompt: string; suffix: string } }[] = [];
/** Ollama's own API: one model fills gaps, the other says it can't. */
const ollama = (async (url: string, init: RequestInit) => {
  const body = JSON.parse(init.body as string) as { model: string; prompt: string; suffix: string };
  asked.push({ url, body });
  return body.model === "ok-model" ? new Response(JSON.stringify({ response: "a + b;" })) : new Response(JSON.stringify({ error: "does not support insert" }), { status: 400 });
}) as unknown as typeof fetch;

beforeAll(async () => {
  fake = await startFakeProvider();
  const provider = (id: "groq" | "ollama", locality: "cloud" | "local") => ({ id, displayName: id, locality, adapter: new OpenAICompatibleAdapter({ id, displayName: id, locality, baseUrl: fake.baseUrl, freeTier: locality === "local" ? "local" : "pricing_field" }) });
  ctx = await createTestContext({}, undefined, { fetchImpl: ollama, providers: [provider("groq", "cloud"), provider("ollama", "local")], routerOptions: { sleep: async () => {}, maxRetries: 0 } });
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "c@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  headers = { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
});
const complete = (payload: object) => ctx.app.inject({ method: "POST", url: "/v1/code/complete", headers, payload: { path: "src/a.ts", prefix: "const sum = ", suffix: "\nexport {};", ...payload } });

describe("inline completion", () => {
  it("asks a chat model with the cursor marked and other files as context", async () => {
    const res = await complete({ model: "groq:ok-model", context: [{ path: "b.ts", text: "const b = 1;" }] });
    expect(res.json()).toEqual({ text: "Hello world", model: "groq:ok-model" });
    const sent = String(fake.calls.at(-1)?.messages?.at(-1)?.content);
    expect(sent).toContain("const sum = <CURSOR/>\nexport {};");
    expect(sent).toContain('<other_file path="b.ts">');
  });

  it("asks an Ollama model to fill the gap, and remembers one that can't", async () => {
    expect((await complete({ model: "ollama:ok-model" })).json()).toEqual({ text: "a + b;", model: "ollama:ok-model" });
    expect(asked[0]).toMatchObject({ url: "http://127.0.0.1:11434/api/generate", body: { prompt: "const sum = ", suffix: "\nexport {};" } });
    for (let i = 0; i < 2; i++) expect((await complete({ model: "ollama:vision-model" })).json().text).toBe("Hello world");
    expect(asked.filter((a) => a.body.model === "vision-model")).toHaveLength(1);
  });

  it("refuses paid models unless allowed, and passes on what went wrong", async () => {
    expect((await complete({ model: "groq:nope" })).statusCode).toBe(404);
    expect((await complete({ model: "groq:rate-limited" })).statusCode).toBe(429);
    expect((await ctx.app.inject({ method: "POST", url: "/v1/code/complete", payload: {} })).statusCode).toBe(401);
  });

  it("cleans up what models add", () => {
    expect(tidy("```ts\nreturn 1;\n```", "  ", "")).toBe("return 1;");
    expect(tidy("<think>hm</think>x", "a = ", "")).toBe("x");
    expect(tidy("const a = 1;", "let z;\nconst a = ", "")).toBe("1;");
    expect(tidy("a, b)", "call(", ");")).toBe("a, b");
    expect(tidy("\n  return 1;\n}", "function f() {", "\n}")).toBe("\n  return 1;");
    // The inner block still needs its bracket.
    expect(tidy("\n    y();\n  }", "function f() {\n  if (x) {", "\n}")).toBe("\n    y();\n  }");
    expect(tidy("  \n ", "a", "")).toBe("");
    expect(tidy(Array(30).fill("x").join("\n"), "", "").split("\n")).toHaveLength(12);
  });
});
