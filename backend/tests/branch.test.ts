import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ConversationDetailSchema, ProjectResponseSchema } from "@pexveth/api-contracts";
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
  token = await register("branch@example.com");
  other = await register("branch-other@example.com");
});

afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const call = (method: "GET" | "POST", url: string, payload?: object, t = token) =>
  ctx.app.inject({ method, url, headers: { authorization: `Bearer ${t}` }, ...(payload ? { payload } : {}) });
const detail = async (id: string) => ConversationDetailSchema.parse((await call("GET", `/v1/conversations/${id}`)).json());

describe("branching", () => {
  it("copies the chat up to a message into a new chat in the same project, leaving the original intact", async () => {
    const { project } = ProjectResponseSchema.parse((await call("POST", "/v1/projects", { name: "Branchy" })).json());
    const id = (await call("POST", "/v1/conversations", { projectId: project.id })).json().conversation.id as string;
    await call("POST", `/v1/conversations/${id}/reply`, { content: "first", model: "groq:ok-model" });
    await call("POST", `/v1/conversations/${id}/reply`, { content: "second", model: "groq:ok-model" });
    const original = await detail(id);
    expect(original.messages).toHaveLength(4);
    const firstAnswer = original.messages[1]!;

    const res = await call("POST", `/v1/conversations/${id}/branch`, { fromMessageId: firstAnswer.id });
    expect(res.statusCode).toBe(201);
    const copy = res.json().conversation;
    expect(copy.title).toBe(`${original.conversation.title} (branch)`);
    expect(copy.projectId).toBe(project.id);
    const branched = await detail(copy.id);
    expect(branched.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "first"],
      ["assistant", firstAnswer.content],
    ]);
    expect(branched.messages.every((m) => !original.messages.some((o) => o.id === m.id))).toBe(true);
    expect((await detail(id)).messages).toHaveLength(4);

    // The branch continues independently.
    await call("POST", `/v1/conversations/${copy.id}/reply`, { content: "a different direction", model: "groq:ok-model" });
    expect((await detail(copy.id)).messages).toHaveLength(4);
    expect((await detail(id)).messages.map((m) => m.content)).not.toContain("a different direction");
  });

  it("keeps tool results that belong to copied tool calls", async () => {
    const id = (await call("POST", "/v1/conversations", {})).json().conversation.id as string;
    await call("POST", `/v1/conversations/${id}/reply`, { content: 'TOOL calculate {"expression":"2+2"}', model: "groq:tool-model", tools: true });
    const msgs = (await detail(id)).messages;
    const caller = msgs.find((m) => m.toolCalls?.length)!;
    const copy = (await call("POST", `/v1/conversations/${id}/branch`, { fromMessageId: caller.id })).json().conversation;
    expect((await detail(copy.id)).messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  });

  it("rejects unknown messages and other people's chats", async () => {
    const id = (await call("POST", "/v1/conversations", {})).json().conversation.id as string;
    expect((await call("POST", `/v1/conversations/${id}/branch`, { fromMessageId: "msg_nope" })).statusCode).toBe(404);
    expect((await call("POST", `/v1/conversations/${id}/branch`, { fromMessageId: "msg_nope" }, other)).statusCode).toBe(404);
    expect((await call("POST", `/v1/conversations/${id}/branch`, {})).statusCode).toBe(400);
  });
});

describe("folders", () => {
  const send = (method: "PATCH" | "POST", url: string, payload: object, t = token) => ctx.app.inject({ method, url, headers: { authorization: `Bearer ${t}` }, payload });
  const folders = async (t = token) =>
    ((await call("GET", "/v1/conversations", undefined, t)).json().conversations as { title: string; folder: string | null }[]).map((c) => [c.title, c.folder]);

  it("files, renames, merges and removes without losing chats or touching another user's", async () => {
    const make = async (title: string, t = token) => (await call("POST", "/v1/conversations", { title }, t)).json().conversation.id as string;
    const [a, b] = [await make("A"), await make("B")];
    const theirs = await make("Theirs", other);
    const order = (await folders()).map(([title]) => title);
    await send("PATCH", `/v1/conversations/${a}`, { folder: " Work " });
    await send("PATCH", `/v1/conversations/${b}`, { folder: "Home" });
    await send("PATCH", `/v1/conversations/${theirs}`, { folder: "Work" }, other);
    // Filing keeps the list's order.
    expect((await folders()).map(([title]) => title)).toEqual(order);
    expect(await folders()).toEqual(expect.arrayContaining([["A", "Work"], ["B", "Home"]]));
    expect((await send("POST", "/v1/conversations/folders", { from: "Work", to: "Home" })).statusCode).toBe(204);
    expect((await folders()).filter(([, f]) => f === "Home")).toHaveLength(2);
    expect((await send("POST", "/v1/conversations/folders", { from: "Home", to: null })).statusCode).toBe(204);
    expect((await folders()).filter(([, f]) => f)).toEqual([]);
    expect(await folders(other)).toEqual([["Theirs", "Work"]]);
    expect((await send("POST", "/v1/conversations/folders", { from: "Work", to: "x" })).statusCode).toBe(404);
    expect((await send("PATCH", `/v1/conversations/${a}`, { folder: "  " })).statusCode).toBe(400);
  });
});
