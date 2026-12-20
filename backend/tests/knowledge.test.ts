import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ChatStreamEventSchema, ProjectDocumentListResponseSchema, ProjectResponseSchema } from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { chunk, selectExcerpts, tokenize } from "../services/project-management/retrieval";
import { createTestContext, type TestContext } from "./helpers";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";

let fake: FakeProvider;
let ctx: TestContext;
let token: string;
let other: string;

async function register(email: string) {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } },
  });
  return AuthResponseSchema.parse(res.json()).tokens.accessToken;
}

beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "groq", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "all" });
  ctx = await createTestContext({}, undefined, {
    providers: [{ id: "groq", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
  });
  token = await register("kb@example.com");
  other = await register("kb-other@example.com");
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, t = token) =>
  ctx.app.inject({ method, url, headers: { authorization: `Bearer ${t}` }, ...(payload ? { payload } : {}) });

describe("retrieval", () => {
  it("splits code identifiers and drops filler words", () => {
    expect(tokenize("How does refreshAccessToken work in the auth_service?")).toEqual(["does", "refresh", "access", "token", "work", "auth", "service"]);
  });

  it("chunks long files with overlap and without losing text", () => {
    const text = Array.from({ length: 200 }, (_, i) => `line ${i} of the document`).join("\n");
    const parts = chunk(text);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts[0]!.startsWith("line 0 ")).toBe(true);
    expect(parts.at(-1)!.endsWith("line 199 of the document")).toBe(true);
    for (let i = 0; i < 200; i++) expect(parts.some((p) => p.includes(`line ${i} of`)), `line ${i}`).toBe(true);
  });

  it("ranks the relevant file first and always includes notes", () => {
    const docs = [
      { name: "billing.md", kind: "file" as const, content: "Invoices are generated monthly. Stripe webhooks update payment status." },
      { name: "auth.ts", kind: "file" as const, content: "export function refreshAccessToken(token: string) { /* rotates the refresh token */ }" },
      { name: "Team note", kind: "note" as const, content: "We deploy on Fridays only after review." },
    ];
    const picked = selectExcerpts("how is the refresh token rotated?", docs);
    expect(picked[0]?.name).toBe("Team note");
    expect(picked.map((p) => p.name)).toContain("auth.ts");
    expect(picked.map((p) => p.name)).not.toContain("billing.md");
  });
});

describe("project files and notes", () => {
  it("stores files and notes, and adds the relevant excerpts to project chats", async () => {
    const { project } = ProjectResponseSchema.parse((await call("POST", "/v1/projects", { name: "Payments" })).json());
    const base = `/v1/projects/${project.id}/documents`;
    expect((await call("POST", base, { kind: "file", name: "webhooks.md", content: "Stripe webhooks must be verified with the signing secret before trusting them." })).statusCode).toBe(201);
    expect((await call("POST", base, { kind: "file", name: "styles.css", content: "body { color: black; }" })).statusCode).toBe(201);
    expect((await call("POST", base, { kind: "note", name: "Rule", content: "Amounts are stored in cents." })).statusCode).toBe(201);
    const list = ProjectDocumentListResponseSchema.parse((await call("GET", base)).json());
    expect(list.documents.map((d) => [d.kind, d.name])).toEqual([
      ["file", "styles.css"],
      ["file", "webhooks.md"],
      ["note", "Rule"],
    ]);

    const convo = (await call("POST", "/v1/conversations", { projectId: project.id })).json().conversation.id as string;
    const before = fake.calls.length;
    const res = await call("POST", `/v1/conversations/${convo}/reply`, { content: "How do I verify Stripe webhooks?", model: "groq:ok-model" });
    const events = res.body.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => ChatStreamEventSchema.parse(JSON.parse(b.slice(6))));
    const context = events.find((e) => e.type === "context");
    expect(context).toEqual({ type: "context", sources: ["Rule", "webhooks.md"] });
    const sent = fake.calls.slice(before).find((c) => c.path === "/chat/completions");
    const system = String(sent?.messages?.[0]?.content);
    expect(system).toContain("signing secret");
    expect(system).toContain("Amounts are stored in cents.");
    expect(system).not.toContain("color: black");
  });

  it("validates, enforces limits and keeps files private", async () => {
    const { project } = ProjectResponseSchema.parse((await call("POST", "/v1/projects", { name: "Private KB" })).json());
    const base = `/v1/projects/${project.id}/documents`;
    expect((await call("POST", base, { kind: "file", name: "", content: "x" })).statusCode).toBe(400);
    expect((await call("POST", base, { kind: "pdf", name: "a", content: "x" })).statusCode).toBe(400);
    const doc = (await call("POST", base, { kind: "note", name: "Secret", content: "Only mine." })).json().document;
    expect((await call("GET", base, undefined, other)).statusCode).toBe(404);
    expect((await call("POST", base, { kind: "note", name: "x", content: "y" }, other)).statusCode).toBe(404);
    expect((await call("DELETE", `${base}/${doc.id}`, undefined, other)).statusCode).toBe(404);
    expect((await call("DELETE", `${base}/${doc.id}`)).statusCode).toBe(204);
    expect(ProjectDocumentListResponseSchema.parse((await call("GET", base)).json()).documents).toEqual([]);
  });
});

describe("search by meaning", () => {
  it("finds the right file by meaning once the project has a model, and indexes each piece once", async () => {
    const { project } = ProjectResponseSchema.parse((await ctx.app.inject({ method: "POST", url: "/v1/projects", headers: { authorization: `Bearer ${token}` }, payload: { name: "Garage" } })).json());
    const add = (name: string, content: string) => ctx.app.inject({ method: "POST", url: `/v1/projects/${project.id}/documents`, headers: { authorization: `Bearer ${token}` }, payload: { kind: "file", name, content } });
    await add("upkeep.txt", "Vehicle servicing: every 10,000 km, change the oil and check the brakes.");
    await add("recipes.txt", "Pasta for dinner: boil water, add salt.");
    const ask = async () => {
      const id = (await ctx.app.inject({ method: "POST", url: "/v1/conversations", headers: { authorization: `Bearer ${token}` }, payload: { projectId: project.id } })).json().conversation.id as string;
      const res = await ctx.app.inject({ method: "POST", url: `/v1/conversations/${id}/reply`, headers: { authorization: `Bearer ${token}` }, payload: { content: "When should my car go to the garage?", model: "groq:ok-model" } });
      return res.body.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)) as { type: string; sources?: string[] }).find((e) => e.type === "context")?.sources ?? [];
    };
    expect(await ask()).toEqual([]);
    const models = (await ctx.app.inject({ method: "GET", url: "/v1/models/embeddings", headers: { authorization: `Bearer ${token}` } })).json().models as { ref: string }[];
    expect(models.map((m) => m.ref)).toContain("groq:meaning-embed");
    await ctx.app.inject({ method: "PATCH", url: `/v1/projects/${project.id}`, headers: { authorization: `Bearer ${token}` }, payload: { embeddingModel: "groq:meaning-embed" } });
    const before = fake.calls.filter((c) => c.path === "/embeddings").length;
    expect(await ask()).toEqual(["upkeep.txt"]);
    expect(await ask()).toEqual(["upkeep.txt"]);
    // Two pieces once, then only the questions.
    expect(fake.calls.filter((c) => c.path === "/embeddings").length - before).toBe(3);
    await ctx.app.inject({ method: "PATCH", url: `/v1/projects/${project.id}`, headers: { authorization: `Bearer ${token}` }, payload: { embeddingModel: "groq:gone-embed" } });
    expect(await ask()).toEqual([]);
  });
});
