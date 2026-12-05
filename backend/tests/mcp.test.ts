import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthResponseSchema,
  ChatStreamEventSchema,
  ConversationDetailSchema,
  McpServerListResponseSchema,
  McpServerResponseSchema,
  McpServerTestResponseSchema,
  type ChatStreamEvent,
} from "@pexveth/api-contracts";
import { loadConfig, mcpEnabled } from "../core/config";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { McpClient, McpError, serverEnv, validateLaunch } from "../services/extensions/mcp/client";
import { mcpToolName } from "../services/extensions/mcp/service";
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
