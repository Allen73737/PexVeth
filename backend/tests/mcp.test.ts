import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthResponseSchema,
  ChatStreamEventSchema,
  ConversationDetailSchema,
  McpOffersResponseSchema,
  McpServerListResponseSchema,
  McpServerResponseSchema,
  McpServerTestResponseSchema,
  type ChatStreamEvent,
} from "@pexveth/api-contracts";
import { loadConfig, mcpEnabled } from "../core/config";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { McpClient, McpError, serverEnv, validateLaunch } from "../services/extensions/mcp/client";
import { McpHttpClient } from "../services/extensions/mcp/http-client";
import { mcpToolName } from "../services/extensions/mcp/service";
import { Vault } from "../core/vault";
import { mcpServers } from "../database/schema";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));
// The real launch path: node.exe runs the fixture (through cmd.exe on Windows, as npx would).
const fixtureClient = () => new McpClient(process.execPath, [FIXTURE], { startTimeoutMs: 20_000, callTimeoutMs: 10_000 });

describe("MCP client", () => {
  it("handshakes, pages through tools, calls them, and refuses server requests", async () => {
    process.env.PEXVETH_TEST_SECRET = "must-not-leak";
    const client = fixtureClient();
    try {
      await client.start();
      expect(client.serverName).toBe("fake-mcp");
      expect((await client.listTools()).map((t) => t.name)).toEqual(["echo", "fail", "env_has", "ask.client"]);
      expect(await client.callTool("echo", { text: "hi" })).toBe("echo: hi");
      await expect(client.callTool("fail", {})).rejects.toMatchObject({ kind: "tool", message: "disk is full" });
      await expect(client.callTool("nope", {})).rejects.toBeInstanceOf(McpError);
      // A server can't make PexVeth run a model for it, and doesn't see PexVeth's environment.
      expect(await client.callTool("ask.client", {})).toBe("refused: -32601");
      expect(await client.callTool("env_has", { name: "PEXVETH_TEST_SECRET" })).toBe("false");
      expect(await client.callTool("env_has", { name: process.platform === "win32" ? "SystemRoot" : "PATH" })).toBe("true");
    } finally {
      client.close();
      delete process.env.PEXVETH_TEST_SECRET;
    }
    await expect(client.callTool("echo", { text: "x" })).rejects.toMatchObject({ kind: "closed" });
  }, 30_000);

  it("reports programs that can't start", async () => {
    const client = new McpClient("pexveth-no-such-program-xyz", [], { startTimeoutMs: 8_000 });
    await expect(client.start()).rejects.toBeInstanceOf(McpError);
    client.close();
  }, 15_000);

  it("validates launch lines and strips the environment", () => {
    expect(validateLaunch("npx", ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\me\\Documents"])).toBeNull();
    for (const bad of ["a&b", "a|b", "x>y", "%PATH%", 'say "hi"', "two\nlines", "^x", "!x"]) expect(validateLaunch("npx", [bad]), bad).not.toBeNull();
    expect(validateLaunch("", [])).not.toBeNull();
    expect(serverEnv({ PATH: "p", OPENROUTER_API_KEY: "k", AUTH_TOKEN_SECRET: "s", userprofile: "u" })).toEqual({ PATH: "p", userprofile: "u" });
    expect(mcpToolName("files", "read.file/v2")).toBe("mcp__files__read_file_v2");
    expect(mcpToolName("x", "y".repeat(80)).length).toBe(64);
  });

  it("is on by default only in the desktop engine", () => {
    expect(mcpEnabled(loadConfig({ NODE_ENV: "test", DEPLOYMENT: "desktop" }))).toBe(true);
    expect(mcpEnabled(loadConfig({ NODE_ENV: "test" }))).toBe(false);
    expect(() => loadConfig({ NODE_ENV: "production", MCP_ENABLED: "true", DATABASE_DRIVER: "postgres", DATABASE_URL: "postgres://x/y", API_KEY_PEPPER: "p".repeat(32), AUTH_TOKEN_SECRET: "s".repeat(32) })).toThrow(/desktop engine/);
  });
});

async function register(ctx: TestContext, email: string) {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
}

describe("MCP on a hosted server", () => {
  it("lists nothing runnable and refuses to add servers", async () => {
    const ctx = await createTestContext();
    try {
      const auth = await register(ctx, "hosted@example.com");
      expect(McpServerListResponseSchema.parse((await ctx.app.inject({ method: "GET", url: "/v1/mcp-servers", headers: auth })).json())).toEqual({ servers: [], available: false });
      const res = await ctx.app.inject({ method: "POST", url: "/v1/mcp-servers", headers: auth, payload: { name: "x", command: "npx" } });
      expect(res.statusCode).toBe(403);
    } finally {
      await ctx.close();
    }
  });
});

describe("MCP servers in the desktop engine", () => {
  let fake: FakeProvider;
  let ctx: TestContext;
  let auth: { authorization: string };

  beforeAll(async () => {
    fake = await startFakeProvider();
    const adapter = new OpenAICompatibleAdapter({ id: "groq", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "all" });
    ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, {
      providers: [{ id: "groq", displayName: "Fake", locality: "cloud", adapter }],
      routerOptions: { sleep: async () => {}, maxRetries: 0 },
      mcpOptions: { startTimeoutMs: 20_000, callTimeoutMs: 10_000 },
    });
    auth = await register(ctx, "mcp@example.com");
  });

  afterAll(async () => {
    await ctx.close();
    await fake.close();
  });

  const add = (payload: object) => ctx.app.inject({ method: "POST", url: "/v1/mcp-servers", headers: auth, payload });
  const events = (body: string): ChatStreamEvent[] =>
    body
      .split("\n\n")
      .filter((b) => b.startsWith("data: "))
      .map((b) => ChatStreamEventSchema.parse(JSON.parse(b.slice(6))));

  it("adds, tests, edits and removes servers with validation", async () => {
    expect((await add({ name: "Bad Name", command: "npx" })).statusCode).toBe(400);
    expect((await add({ name: "evil", command: "npx", args: ["a & calc"] })).statusCode).toBe(400);
    const created = McpServerResponseSchema.parse((await add({ name: "fx", command: process.execPath, args: [FIXTURE] })).json()).server;
    expect((await add({ name: "fx", command: "npx" })).statusCode).toBe(409);

    const tested = McpServerTestResponseSchema.parse((await ctx.app.inject({ method: "POST", url: `/v1/mcp-servers/${created.id}/test`, headers: auth })).json());
    expect(tested).toMatchObject({ ok: true, serverName: "fake-mcp" });
    expect(tested.tools.map((t) => t.name)).toEqual(["echo", "fail", "env_has", "ask.client"]);

    const broken = McpServerResponseSchema.parse((await add({ name: "broken", command: "pexveth-no-such-program-xyz" })).json()).server;
    const failed = McpServerTestResponseSchema.parse((await ctx.app.inject({ method: "POST", url: `/v1/mcp-servers/${broken.id}/test`, headers: auth })).json());
    expect(failed.ok).toBe(false);
    expect(failed.error).toBeTruthy();
    const off = await ctx.app.inject({ method: "PATCH", url: `/v1/mcp-servers/${broken.id}`, headers: auth, payload: { enabled: false } });
    expect(off.json().server.enabled).toBe(false);
    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/mcp-servers/${broken.id}`, headers: auth })).statusCode).toBe(204);

    // Another user can't see or touch it.
    const other = await register(ctx, "other@example.com");
    expect((await ctx.app.inject({ method: "GET", url: "/v1/mcp-servers", headers: other })).json().servers).toEqual([]);
    expect((await ctx.app.inject({ method: "DELETE", url: `/v1/mcp-servers/${created.id}`, headers: other })).statusCode).toBe(404);
  }, 40_000);

  it("lists what servers have to read and say, and fetches what the user picks", async () => {
    const send = (method: "GET" | "POST", url: string, payload?: object, headers = auth) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    const broken = (await add({ name: "asleep", command: "pexveth-no-such-program-xyz" })).json().server.id as string;
    const { servers } = McpOffersResponseSchema.parse((await send("GET", "/v1/mcp-offers")).json());
    expect(servers.map((s) => [s.name, !!s.error])).toEqual([["asleep", true], ["fx", false]]);
    const fx = servers[1]!;
    expect(fx.resources).toEqual([{ uri: "notes://today", name: "today.md", description: "Today's notes" }, { uri: "pic://1", name: "logo.png", description: "" }]);
    expect(fx.prompts).toEqual([
      { name: "review", title: "Review code", description: "", arguments: [{ name: "language", description: "", required: true }, { name: "tone", description: "How to say it", required: false }] },
    ]);
    const at = `/v1/mcp-servers/${fx.id}`;
    expect((await send("POST", `${at}/resource`, { uri: "notes://today" })).json()).toEqual({ text: "Buy milk", shortened: false });
    expect((await send("POST", `${at}/resource`, { uri: "pic://1" })).json().error.message).toMatch(/isn't text/);
    expect((await send("POST", `${at}/prompt`, { name: "review", arguments: { language: "Rust", tone: "kindly" } })).json().text).toBe("Review this Rust, kindly");
    const missing = await send("POST", `${at}/prompt`, { name: "review" });
    expect([missing.statusCode, missing.json().error.message]).toEqual([400, "fx: language is missing"]);

    const other = await register(ctx, "nosy@example.com");
    expect((await send("GET", "/v1/mcp-offers", undefined, other)).json().servers).toEqual([]);
    expect((await send("POST", `${at}/resource`, { uri: "notes://today" }, other)).statusCode).toBe(404);
    await ctx.app.inject({ method: "DELETE", url: `/v1/mcp-servers/${broken}`, headers: auth });
  }, 40_000);

  it("offers MCP tools in Chat and runs one only after approval", async () => {
    const convo = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: auth, payload: {} })).json().conversation.id as string;
    const reply = (payload: object) =>
      ctx.app.inject({ method: "POST", url: `/v1/conversations/${convo}/reply`, headers: auth, payload: { model: "groq:tool-model", tools: true, ...payload } });

    const before = fake.calls.length;
    const first = events((await reply({ content: 'TOOL mcp__fx__echo {"text":"from chat"}' })).body);
    const offered = fake.calls.slice(before).find((c) => c.path === "/chat/completions");
    expect(offered?.tools?.map((t) => t.function.name)).toEqual(expect.arrayContaining(["calculate", "mcp__fx__echo", "mcp__fx__ask_client"]));

    const approval = first.find((e) => e.type === "tool_approval") as Extract<ChatStreamEvent, { type: "tool_approval" }>;
    expect(approval.calls[0]).toMatchObject({ name: "mcp__fx__echo", summary: 'fx → echo {"text":"from chat"}' });
    expect(first.some((e) => e.type === "tool_result")).toBe(false);

    const resumed = events((await reply({ toolDecisions: [{ id: approval.calls[0]!.id, approve: true }] })).body);
    expect(resumed.find((e) => e.type === "tool_result")).toMatchObject({ name: "mcp__fx__echo", ok: true, content: "echo: from chat" });
    const stored = ConversationDetailSchema.parse((await ctx.app.inject({ method: "GET", url: `/v1/conversations/${convo}`, headers: auth })).json());
    expect(stored.messages.find((m) => m.role === "tool")).toMatchObject({ toolName: "mcp__fx__echo", content: "echo: from chat" });
  }, 40_000);
});

describe("the vault", () => {
  it("opens only what it sealed, for the same owner and with the same key", () => {
    const vault = new Vault({ API_KEY_PEPPER: "a".repeat(32) });
    const sealed = vault.seal("top secret", "mcp_1");
    expect(sealed).not.toContain("secret");
    expect(vault.seal("top secret", "mcp_1")).not.toBe(sealed);
    expect(vault.open(sealed, "mcp_1")).toBe("top secret");
    expect(vault.open(sealed, "mcp_2")).toBeNull();
    expect(new Vault({ API_KEY_PEPPER: "b".repeat(32) }).open(sealed, "mcp_1")).toBeNull();
    const at = sealed.length - 6;
    expect(vault.open(sealed.slice(0, at) + (sealed[at] === "A" ? "B" : "A") + sealed.slice(at + 1), "mcp_1")).toBeNull();
    expect(vault.open("nonsense", "mcp_1")).toBeNull();
  });
});

describe("online MCP servers and saved keys", () => {
  const seen: { url: string; method: string; auth: string | null; session: string | null; redirect: string | undefined }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    seen.push({ url, method: init.method!, auth: headers.get("authorization"), session: headers.get("mcp-session-id"), redirect: init.redirect });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (headers.get("authorization") !== "Bearer good") return new Response("no", { status: 401 });
    const msg = JSON.parse(init.body as string) as { id?: number; method: string; params: { name?: string; arguments?: { text: string } } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const answer = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
    if (msg.method === "initialize") return Response.json(answer({ serverInfo: { name: "online" } }), { headers: { "mcp-session-id": "s1" } });
    if (msg.method === "tools/list") return Response.json(answer({ tools: [{ name: "echo", inputSchema: { type: "object" } }] }));
    // A stream with a request of the server's own before the answer.
    const events = [{ jsonrpc: "2.0", id: 99, method: "sampling/createMessage" }, answer({ content: [{ type: "text", text: `online: ${msg.params.arguments?.text}` }] })];
    return new Response(events.map((e) => `event: message\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;

  it("connects over https with a key that is stored sealed and never shown again", async () => {
    const ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, { mcpOptions: { fetchImpl, startTimeoutMs: 20_000 } });
    try {
      const auth = await register(ctx, "online@example.com");
      const send = (method: "POST" | "PATCH", url: string, payload?: object) => ctx.app.inject({ method, url, headers: auth, ...(payload ? { payload } : {}) });
      const add = (payload: object) => send("POST", "/v1/mcp-servers", { transport: "http", ...payload });
      for (const command of ["http://example.com/mcp", "https://user:pw@example.com/mcp", "file:///x", "npx"]) expect((await add({ name: "bad", command })).statusCode, command).toBe(400);
      expect((await add({ name: "bad", command: "https://example.com/mcp", secrets: { Authorization: "a\r\nX: b" } })).statusCode).toBe(400);

      const made = await add({ name: "online", command: "https://example.com/mcp", secrets: { Authorization: "Bearer wrong" } });
      const { server } = McpServerResponseSchema.parse(made.json());
      expect(server).toMatchObject({ transport: "http", secretNames: ["Authorization"] });
      expect(made.body).not.toContain("wrong");
      const test = async () => McpServerTestResponseSchema.parse((await send("POST", `/v1/mcp-servers/${server.id}/test`)).json());
      expect((await test()).error).toContain("Check its key");

      expect((await send("PATCH", `/v1/mcp-servers/${server.id}`, { secrets: { Authorization: "Bearer good" } })).body).not.toContain("good");
      expect(await test()).toMatchObject({ ok: true, serverName: "online", tools: [{ name: "echo" }] });
      const rows = await ctx.database.db.select().from(mcpServers);
      expect(JSON.stringify(rows)).not.toContain("Bearer");
      expect(seen.at(-1)).toMatchObject({ auth: "Bearer good", session: "s1", redirect: "error" });

      const client = new McpHttpClient("https://example.com/mcp", { Authorization: "Bearer good" }, { fetchImpl });
      await client.start();
      expect(await client.callTool("echo", { text: "hi" })).toBe("online: hi");
      client.close();
      await expect(client.callTool("echo", {})).rejects.toMatchObject({ kind: "closed" });

      // Pointing the server somewhere else must not send the old key there.
      const moved = await send("PATCH", `/v1/mcp-servers/${server.id}`, { command: "https://other.example/mcp" });
      expect(moved.json().server.secretNames).toEqual([]);
      await test();
      expect(seen.filter((s) => s.url.startsWith("https://other.example")).every((s) => s.auth === null)).toBe(true);
    } finally {
      await ctx.close();
    }
  }, 40_000);

  it("gives a local server only the keys saved for it", async () => {
    const client = new McpClient(process.execPath, [FIXTURE], { startTimeoutMs: 20_000 }, { MY_KEY: "x" });
    try {
      await client.start();
      expect(await client.callTool("env_has", { name: "MY_KEY" })).toBe("true");
      expect(process.env.MY_KEY).toBeUndefined();
    } finally {
      client.close();
    }
  }, 30_000);
});
