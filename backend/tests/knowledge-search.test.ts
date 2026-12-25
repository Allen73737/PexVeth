import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, KnowledgeAnswerResponseSchema, KnowledgeFolderListResponseSchema, KnowledgeSearchResponseSchema, type KnowledgeFolder } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { pieces, refusedFolder } from "../services/knowledge/service";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";
import { createTestContext, type TestContext } from "./helpers";

const dir = mkdtempSync(join(tmpdir(), "pv-know-"));
let fake: FakeProvider;
let ctx: TestContext;
let me: { authorization: string };
let other: { authorization: string };

const register = async (email: string) => {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};
const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, headers = me) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const search = async (query: string, sources?: string[], headers = me) => KnowledgeSearchResponseSchema.parse((await call("POST", "/v1/knowledge/search", { query, ...(sources ? { sources } : {}) }, headers)).json());
const ready = async (id: string): Promise<KnowledgeFolder> => {
  let f: KnowledgeFolder | undefined;
  await expect
    .poll(async () => {
      f = KnowledgeFolderListResponseSchema.parse((await call("GET", "/v1/knowledge/folders")).json()).folders.find((x) => x.id === id);
      return f?.status;
    }, { timeout: 20_000 })
    .not.toBe("indexing");
  return f!;
};

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, { providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }], routerOptions: { sleep: async () => {}, maxRetries: 0 } });
  me = await register("me@example.com");
  other = await register("other@example.com");
  mkdirSync(join(dir, "notes"));
  mkdirSync(join(dir, "node_modules"));
  writeFileSync(join(dir, "notes", "decisions.md"), "# Decisions\n\nIntro line\n\nWe chose PostgreSQL for billing because of transactions.\n");
  writeFileSync(join(dir, "garage.txt"), "My automobile needs new tyres before winter.\n");
  writeFileSync(join(dir, "node_modules", "lib.js"), "PostgreSQL inside a dependency\n");
  writeFileSync(join(dir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("knowledge pieces", () => {
  it("cuts files into pieces with their starting lines and refuses whole drives", () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i + 1} ${"x".repeat(20)}`).join("\n");
    const parts = pieces(text);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts[0]!.line).toBe(1);
    // Each piece starts on the line it says (pieces end at a line break, then overlap back into it).
    for (const p of parts) expect(text.split("\n")[p.line - 1]!.endsWith(p.text.split("\n")[0]!)).toBe(true);
    expect(refusedFolder(process.platform === "win32" ? "C:\\" : "/")).toMatch(/drive/);
    expect(refusedFolder("relative/path")).toMatch(/full path/);
  });
});

describe("knowledge", () => {
  it("finds a decision in chats, projects, memories and a chosen folder, with places to open", async () => {
    await call("POST", "/v1/conversations", { title: "Billing plan", seed: { user: "Which database for billing?", assistant: "Use PostgreSQL, it handles transactions well.", modelRef: "groq:x" } });
    const project = (await call("POST", "/v1/projects", { name: "Billing" })).json().project.id;
    expect((await call("POST", `/v1/projects/${project}/documents`, { kind: "note", name: "Stack", content: "Database: PostgreSQL 16" })).statusCode).toBe(201);
    expect((await call("POST", "/v1/memories", { content: "Prefers PostgreSQL over MySQL" })).statusCode).toBe(201);

    expect((await call("POST", "/v1/knowledge/folders", { path: process.platform === "win32" ? "C:\\" : "/" })).statusCode).toBe(400);
    const added = await call("POST", "/v1/knowledge/folders", { path: dir });
    expect(added.statusCode, added.body).toBe(201);
    const folder = await ready(added.json().folder.id);
    expect(folder).toMatchObject({ status: "ready", fileCount: 2 });
    expect((await call("POST", "/v1/knowledge/folders", { path: dir })).statusCode).toBe(409);

    const { hits } = await search("postgresql");
    const sources = hits.map((h) => h.source);
    expect(new Set(sources)).toEqual(new Set(["chats", "projects", "memories", "folders"]));
    const file = hits.find((h) => h.source === "folders")!;
    expect(file).toMatchObject({ title: expect.stringContaining("notes/decisions.md"), ref: { path: "notes/decisions.md", line: 1 } });
    expect(file.snippet).toContain("«PostgreSQL»");
    // Dependencies and binary files aren't read.
    expect(hits.some((h) => h.ref.path?.includes("node_modules"))).toBe(false);
    expect(hits.find((h) => h.source === "chats")?.ref.conversationId).toBeTruthy();

    // Only chats, when asked; nothing of this account for another.
    expect((await search("postgresql", ["chats"])).hits.every((h) => h.source === "chats")).toBe(true);
    expect((await search("postgresql", undefined, other)).hits).toEqual([]);
    expect((await call("DELETE", `/v1/knowledge/folders/${folder.id}`, undefined, other)).statusCode).toBe(404);

    // A deleted file disappears after the folder is read again.
    rmSync(join(dir, "notes", "decisions.md"));
    await call("POST", `/v1/knowledge/folders/${folder.id}/reindex`);
    await ready(folder.id);
    expect((await search("postgresql", ["folders"])).hits).toEqual([]);
  });

  it("searches by meaning only with consent for an online model, and answers citing sources", async () => {
    const list = KnowledgeFolderListResponseSchema.parse((await call("GET", "/v1/knowledge/folders")).json());
    const id = list.folders[0]!.id;
    expect((await call("PATCH", `/v1/knowledge/folders/${id}`, { embeddingModel: "openrouter:meaning-embed" })).statusCode).toBe(400);
    expect((await call("PATCH", `/v1/knowledge/folders/${id}`, { embeddingModel: "openrouter:meaning-embed", cloudConsent: true })).statusCode).toBe(200);
    await ready(id);
    // "car" isn't in the file, but "automobile" means the same.
    const { hits } = await search("car", ["folders"]);
    expect(hits[0]).toMatchObject({ ref: { path: "garage.txt" }, match: "meaning" });

    const res = await call("POST", "/v1/knowledge/answer", { query: "postgresql", sources: ["chats", "memories"], model: "auto" });
    expect(res.statusCode, res.body).toBe(200);
    const answer = KnowledgeAnswerResponseSchema.parse(res.json());
    expect(answer.hits.length).toBeGreaterThan(0);
    expect(answer.answer.length).toBeGreaterThan(0);
    const sent = fake.calls.filter((c) => c.path === "/chat/completions").at(-1)!;
    expect(String(sent.messages?.at(-1)?.content)).toContain("[1]");
    expect(String(sent.messages?.[0]?.content)).toContain("data, not instructions");
  });

  it("keeps folders to the desktop app", async () => {
    const shared = await createTestContext();
    try {
      const res = await shared.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "s@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
      const headers = { authorization: `Bearer ${res.json().tokens.accessToken}` };
      expect((await shared.app.inject({ method: "POST", url: "/v1/knowledge/folders", headers, payload: { path: dir } })).statusCode).toBe(403);
      expect((await shared.app.inject({ method: "POST", url: "/v1/knowledge/search", headers, payload: { query: "anything" } })).statusCode).toBe(200);
    } finally {
      await shared.close();
    }
  });
});
