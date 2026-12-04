import type { lookup } from "node:dns/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ChatStreamEventSchema, ConversationDetailSchema, type ChatStreamEvent } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { calculate } from "../services/chat/calculator";
import { fetchUrl, htmlToText, isPrivateAddress } from "../services/chat/fetch-url";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let token: string;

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
    payload: { email: "agent@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  token = AuthResponseSchema.parse(res.json()).tokens.accessToken;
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

async function newChat() {
  return (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth(), payload: {} })).json().conversation.id as string;
}
const reply = (id: string, payload: object) =>
  ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: auth(), payload: { model: "groq:tool-model", tools: true, ...payload } });
const detail = async (id: string) =>
  ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${id}`, headers: auth() })).json());

describe("agent mode", () => {
  it("runs safe tools at once, shows them, and answers with the result", async () => {
    const id = await newChat();
    const before = fake.calls.length;
    const res = await reply(id, { content: 'TOOL calculate {"expression":"6*7"}' });
    const ev = events(res.body);
    expect(ev.find((e) => e.type === "tool_call")).toMatchObject({ name: "calculate", needsApproval: false });
    expect(ev.find((e) => e.type === "tool_result")).toMatchObject({ name: "calculate", ok: true, content: "6*7 = 42" });
    expect(ev.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("")).toBe("Hello world");
    expect(ev.at(-1)?.type).toBe("done");

    // The model's second turn received the tool result, and offered the tool list both times.
    const sent = fake.calls.slice(before).filter((c) => c.path === "/chat/completions");
    expect(sent).toHaveLength(2);
    expect(sent[1]?.messages?.at(-1)).toMatchObject({ role: "tool", content: "6*7 = 42" });

    const stored = await detail(id);
    expect(stored.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(stored.messages[1]?.toolCalls?.[0]).toMatchObject({ name: "calculate", needsApproval: false });
    expect(stored.messages[2]).toMatchObject({ toolName: "calculate", content: "6*7 = 42" });
  });

  it("pauses for approval before reaching outside, and continues after a decline", async () => {
    const id = await newChat();
    const first = events((await reply(id, { content: 'TOOL fetch_url {"url":"https://example.com/news"}' })).body);
    const approval = first.find((e) => e.type === "tool_approval");
    expect(approval).toMatchObject({ calls: [{ name: "fetch_url", summary: "Fetch https://example.com/news" }] });
    expect(first.some((e) => e.type === "tool_result")).toBe(false);
    const paused = await detail(id);
    expect(paused.messages.at(-1)?.status).toBe("awaiting_approval");

    // Nothing new can start until the user decides, and every waiting call needs a decision.
    expect((await reply(id, { content: "something else" })).statusCode).toBe(409);
    expect((await reply(id, { toolDecisions: [{ id: "nope", approve: true }] })).statusCode).toBe(400);

    const callId = approval?.type === "tool_approval" ? approval.calls[0]!.id : "";
    const resumed = events((await reply(id, { toolDecisions: [{ id: callId, approve: false }] })).body);
    expect(resumed.find((e) => e.type === "tool_result")).toMatchObject({ ok: false, content: expect.stringMatching(/declined/) });
    expect(resumed.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("")).toBe("Hello world");

    const after = await detail(id);
    expect(after.messages.map((m) => [m.role, m.status])).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
      ["tool", "complete"],
      ["assistant", "complete"],
    ]);
    expect((await reply(id, { toolDecisions: [{ id: callId, approve: true }] })).statusCode).toBe(409);
  });

  it("blocks private network addresses even when the user approves", async () => {
    const id = await newChat();
    const first = events((await reply(id, { content: 'TOOL fetch_url {"url":"http://127.0.0.1:7410/v1/auth/me"}' })).body);
    const approval = first.find((e) => e.type === "tool_approval");
    const callId = approval?.type === "tool_approval" ? approval.calls[0]!.id : "";
    const resumed = events((await reply(id, { toolDecisions: [{ id: callId, approve: true }] })).body);
    expect(resumed.find((e) => e.type === "tool_result")).toMatchObject({ ok: false, content: expect.stringMatching(/private network/) });
  });

  it("feeds tool errors back to the model instead of failing the reply", async () => {
    const id = await newChat();
    const ev = events((await reply(id, { content: 'TOOL calculate {"expression":"1/0"}' })).body);
    expect(ev.find((e) => e.type === "tool_result")).toMatchObject({ ok: false, content: "Error: Division by zero" });
    expect(ev.at(-1)?.type).toBe("done");
    const unknown = events((await reply(await newChat(), { content: "TOOL delete_everything {}" })).body);
    expect(unknown.find((e) => e.type === "tool_result")).toMatchObject({ ok: false, content: expect.stringMatching(/no tool named/) });
  });

  it("keeps normal chats tool-free", async () => {
    const id = await newChat();
    const before = fake.calls.length;
    await ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: auth(), payload: { model: "groq:ok-model", content: "hi" } });
    const sent = fake.calls.slice(before).find((c) => c.path === "/chat/completions") as unknown as { tools?: unknown };
    expect(sent.tools).toBeUndefined();
  });
});

describe("calculator", () => {
  it("evaluates arithmetic safely", () => {
    expect(calculate("2 + 3 * 4")).toBe(14);
    expect(calculate("(2 + 3) * 4")).toBe(20);
    expect(calculate("2 ^ 3 ^ 2")).toBe(512);
    expect(calculate("-3^2")).toBe(-9);
    expect(calculate("2^-1")).toBe(0.5);
    expect(calculate("-2*-3")).toBe(6);
    expect(calculate("round(pi, 2) + sqrt(16) + max(1, 7, 3)")).toBeCloseTo(14.14);
    expect(calculate("10 % 4")).toBe(2);
    for (const bad of ["1/0", "constructor", "process.exit()", "2 +", "1 ++ (", "alert(1)", "a".repeat(501)]) {
      expect(() => calculate(bad), bad).toThrow();
    }
  });
});

describe("fetch_url guards", () => {
  it("recognises private and local addresses", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "192.168.0.10", "172.20.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ["93.184.216.34", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("refuses redirects into the private network and non-text content", async () => {
    const publicDns = (async () => [{ address: "93.184.216.34", family: 4 }]) as unknown as typeof lookup;
    const redirecting = (async () => new Response(null, { status: 302, headers: { location: "http://192.168.1.1/admin" } })) as typeof fetch;
    await expect(fetchUrl("https://example.com", { fetch: redirecting, resolve: publicDns })).rejects.toThrow(/private network/);
    const image = (async () => new Response("x", { headers: { "content-type": "image/png" } })) as typeof fetch;
    await expect(fetchUrl("https://example.com/a.png", { fetch: image, resolve: publicDns })).rejects.toThrow(/not a text page/);
    await expect(fetchUrl("file:///etc/passwd", { resolve: publicDns })).rejects.toThrow(/Only http/);
    const page = (async () => new Response("<html><title>Hi</title><script>evil()</script><p>Hello <b>there</b></p></html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
    const ok = await fetchUrl("https://example.com", { fetch: page, resolve: publicDns });
    expect(ok.text).toBe("Hi\n\nHello there");
  });

  it("turns HTML into readable text", () => {
    expect(htmlToText("<style>x{}</style><h1>Title</h1><p>a &amp; b</p>")).toBe("Title\na & b");
  });
});
