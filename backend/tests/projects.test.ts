import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthResponseSchema,
  ConversationListResponseSchema,
  ProjectListResponseSchema,
  ProjectResponseSchema,
} from "@pexveth/api-contracts";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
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
  token = await register("owner@example.com");
  other = await register("other@example.com");
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const as = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, t = token) =>
  ctx.app.inject({ method, url, headers: as(t), ...(payload ? { payload } : {}) });

describe("projects", () => {
  it("creates, lists, updates and validates projects", async () => {
    const created = await call("POST", "/v1/projects", { name: "  Website  ", description: "Marketing site", instructions: "Use British English." });
    expect(created.statusCode).toBe(201);
    const { project } = ProjectResponseSchema.parse(created.json());
    expect(project).toMatchObject({ name: "Website", description: "Marketing site", instructions: "Use British English.", conversationCount: 0 });

    const patched = await call("PATCH", `/v1/projects/${project.id}`, { instructions: "Use US English." });
    expect(ProjectResponseSchema.parse(patched.json()).project.instructions).toBe("Use US English.");

    expect((await call("POST", "/v1/projects", { name: "" })).statusCode).toBe(400);
    expect((await call("POST", "/v1/projects", { name: "x", instructions: "y".repeat(8_001) })).statusCode).toBe(400);
    expect((await call("PATCH", `/v1/projects/${project.id}`, {})).statusCode).toBe(400);

    const list = ProjectListResponseSchema.parse((await call("GET", "/v1/projects")).json());
    expect(list.projects.map((p) => p.name)).toContain("Website");
  });

  it("applies project instructions to every reply in its chats", async () => {
    const { project } = ProjectResponseSchema.parse(
      (await call("POST", "/v1/projects", { name: "Docs", instructions: "Answer in exactly one sentence." })).json(),
    );
    const convo = (await call("POST", "/v1/conversations", { projectId: project.id })).json().conversation;
    expect(convo.projectId).toBe(project.id);

    const before = fake.calls.length;
    await call("POST", `/v1/conversations/${convo.id}/reply`, { content: "What is TLS?", model: "groq:ok-model" });
    const sent = fake.calls.slice(before).find((c) => c.path === "/chat/completions");
    expect(sent?.messages?.[0]).toEqual({ role: "system", content: 'Project "Docs" instructions:\nAnswer in exactly one sentence.' });
    expect(sent?.messages?.at(-1)).toMatchObject({ role: "user", content: "What is TLS?" });

    const inProject = ConversationListResponseSchema.parse((await call("GET", `/v1/conversations?projectId=${project.id}`)).json());
    expect(inProject.conversations.map((c) => c.id)).toEqual([convo.id]);
    expect(ProjectResponseSchema.parse((await call("GET", `/v1/projects/${project.id}`)).json()).project.conversationCount).toBe(1);
  });

  it("moves chats in and out, and keeps them when the project is deleted", async () => {
    const { project } = ProjectResponseSchema.parse((await call("POST", "/v1/projects", { name: "Temp" })).json());
    const convo = (await call("POST", "/v1/conversations", {})).json().conversation;
    expect(convo.projectId).toBeNull();

    const moved = await call("PATCH", `/v1/conversations/${convo.id}`, { projectId: project.id });
    expect(moved.json().conversation.projectId).toBe(project.id);

    expect((await call("DELETE", `/v1/projects/${project.id}`)).statusCode).toBe(204);
    const after = await call("GET", `/v1/conversations/${convo.id}`);
    expect(after.statusCode).toBe(200);
    expect(after.json().conversation.projectId).toBeNull();
    expect((await call("GET", `/v1/projects/${project.id}`)).statusCode).toBe(404);
  });

  it("keeps projects private to their owner", async () => {
    const { project } = ProjectResponseSchema.parse((await call("POST", "/v1/projects", { name: "Private" })).json());
    expect((await call("GET", `/v1/projects/${project.id}`, undefined, other)).statusCode).toBe(404);
    expect((await call("PATCH", `/v1/projects/${project.id}`, { name: "Mine" }, other)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/projects/${project.id}`, undefined, other)).statusCode).toBe(404);
    // Cannot attach someone else's project to your chat, at creation or later.
    expect((await call("POST", "/v1/conversations", { projectId: project.id }, other)).statusCode).toBe(404);
    const mine = (await call("POST", "/v1/conversations", {}, other)).json().conversation;
    expect((await call("PATCH", `/v1/conversations/${mine.id}`, { projectId: project.id }, other)).statusCode).toBe(404);
    expect(ProjectListResponseSchema.parse((await call("GET", "/v1/projects", undefined, other)).json()).projects).toEqual([]);
  });
});
