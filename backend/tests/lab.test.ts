import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, LabRunSchema, labStandings, type LabAnswer, type LabRun } from "@pexveth/api-contracts";
import { labRuns } from "../database/schema";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { mark } from "../services/lab/service";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";
import { createTestContext, type TestContext } from "./helpers";

let fake: FakeProvider;
let ctx: TestContext;
let me: { authorization: string };
let other: { authorization: string };
const register = async (email: string) => {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};
beforeAll(async () => {
  fake = await startFakeProvider();
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({}, undefined, { providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }], routerOptions: { sleep: async () => {}, maxRetries: 0 } });
  [me, other] = [await register("me@example.com"), await register("other@example.com")];
});
afterAll(async () => {
  await ctx.close();
  await fake.close();
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, headers = me) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
const set = {
  name: "Greetings",
  instructions: "Be kind.",
  cases: [
    { id: "a", prompt: "Say hello", check: { type: "contains", value: "hello" } },
    { id: "b", prompt: "SAY 42.", check: { type: "equals", value: "42" } },
    { id: "c", prompt: "Greet me", check: { type: "judge", value: "Says hello" } },
  ],
};
const finished = async (id: string): Promise<LabRun> => {
  for (;;) {
    const run = LabRunSchema.parse((await call("GET", `/v1/lab/runs/${id}`)).json().run);
    if (run.status !== "running") return run;
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("model test lab", () => {
  it("runs every prompt on every model, marks the answers and adds up the cost", async () => {
    const made = await call("POST", "/v1/lab/sets", set);
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().set.id as string;
    expect((await call("POST", `/v1/lab/sets/${id}/runs`, { models: ["openrouter:ok-model"] })).json().error.message).toMatch(/Choose a model to mark/);
    expect((await call("POST", `/v1/lab/sets/${id}/runs`, { models: ["openrouter:nope"], judge: "openrouter:ok-model" })).statusCode).toBe(404);

    const before = fake.calls.length;
    const started = await call("POST", `/v1/lab/sets/${id}/runs`, { models: ["openrouter:ok-model", "openrouter:paid-model", "openrouter:server-error"], judge: "openrouter:ok-model", tries: 2 });
    expect(started.statusCode, started.body).toBe(202);
    const run = await finished(started.json().run.id);
    expect(run.status).toBe("done");
    expect(run.answers).toHaveLength(3 * 3 * 2);
    const by = (model: string, caseId: string) => run.answers.find((a) => a.model === model && a.caseId === caseId)!;
    expect(by("openrouter:ok-model", "a")).toMatchObject({ text: "Hello world", score: 1, costMicros: 0, outputTokens: 3 });
    expect(by("openrouter:ok-model", "b").score).toBe(1);
    expect(by("openrouter:ok-model", "c")).toMatchObject({ score: 0.9, why: "It greets." });
    // 7 tokens in at $1 and 3 out at $2 a million.
    expect(by("openrouter:paid-model", "a").costMicros).toBe(13);
    expect(by("openrouter:server-error", "a")).toMatchObject({ score: null, error: expect.any(String) });

    const sent = fake.calls.slice(before).filter((c) => c.path === "/chat/completions");
    expect(sent[0]?.messages?.[0]).toEqual({ role: "system", content: "Be kind." });
    // The judge isn't told which model it is marking.
    const judged = sent.filter((c) => String(c.messages?.[0]?.content).startsWith("You mark one answer"));
    expect(judged).toHaveLength(4);
    expect(JSON.stringify(judged)).not.toContain("paid-model");

    // Both free and paid did equally well, so the free one comes first; the broken one is last with 0.
    expect(labStandings(run).map((s) => [s.model, s.costMicros, s.failed])).toEqual([
      ["openrouter:ok-model", 0, 0],
      ["openrouter:paid-model", 78, 0],
      ["openrouter:server-error", null, 6],
    ]);
    expect(labStandings(run)[2]?.quality).toBe(0);

    expect((await call("GET", "/v1/lab/sets", undefined, other)).json().sets).toEqual([]);
    expect((await call("GET", `/v1/lab/runs/${run.id}`, undefined, other)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/lab/sets/${id}`, {}, other)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/lab/sets/${id}`, {})).statusCode).toBe(204);
    expect((await call("GET", `/v1/lab/runs/${run.id}`)).statusCode).toBe(404);
  });

  it("shows a run cut off by closing PexVeth as stopped", async () => {
    const { id } = (await call("POST", "/v1/lab/sets", set)).json().set;
    const [user] = await ctx.database.db.query.users.findMany({ limit: 1, where: (u, { eq }) => eq(u.email, "me@example.com") });
    await ctx.database.db.insert(labRuns).values({ id: "lbr_old", setId: id, ownerId: user!.id, status: "running", models: ["openrouter:ok-model"], cases: [], answers: [] });
    expect((await call("GET", `/v1/lab/sets/${id}/runs`)).json().runs[0].status).toBe("stopped");
    // And it doesn't block a new one, which can be stopped.
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, prompt: "Say hello", check: { type: "contains", value: "hello" } }));
    await call("PUT", `/v1/lab/sets/${id}`, { ...set, cases: many });
    const run = (await call("POST", `/v1/lab/sets/${id}/runs`, { models: ["openrouter:ok-model"], tries: 3 })).json().run;
    const stopped = LabRunSchema.parse((await call("POST", `/v1/lab/runs/${run.id}/stop`, {})).json().run);
    expect(stopped.status).toBe("stopped");
    expect(stopped.answers.length).toBeLessThan(150);
  });

  it("marks exact checks fairly", async () => {
    const score = async (type: "contains" | "equals" | "matches" | "json", value: string, text: string) => (await mark({ type, value }, text)).score;
    expect(await score("equals", "Paris", "**Paris**.")).toBe(1);
    expect(await score("equals", "Paris", "Paris, France")).toBe(0);
    expect(await score("contains", "new york", "In New\nYork City")).toBe(1);
    expect(await score("matches", "^\\d{4}-\\d\\d$", "Here:\n2026-12")).toBe(1);
    expect(await score("json", "name, price", 'Sure! ```json\n{"name":"tea","price":2}\n```')).toBe(1);
    expect((await mark({ type: "json", value: "name, price" }, '{"name":"tea"}')).why).toContain("price");
    // A pattern that would never finish is stopped.
    await expect(mark({ type: "matches", value: "^(a+)+$" }, `${"a".repeat(40)}!`)).rejects.toThrow(/seconds/);
    await expect(mark({ type: "matches", value: "(" }, "x")).rejects.toThrow();
  });

  it("orders by quality in steady bands, then cost, then speed", () => {
    const a = (model: string, score: number, costMicros: number | null, latencyMs: number): LabAnswer => ({ model, caseId: "x", try: 1, text: "", score, why: null, error: null, latencyMs, outputTokens: 1, costMicros });
    const order = (answers: LabAnswer[]) => labStandings({ models: answers.map((x) => x.model), answers }).map((s) => s.model);
    expect(order([a("good", 0.95, 50, 900), a("same", 0.95, 10, 900), a("weak", 0.4, 0, 10), a("fast", 0.95, 10, 100)])).toEqual(["fast", "same", "good", "weak"]);
    expect(order([a("unpriced", 0.9, null, 1), a("priced", 0.9, 5, 9)])).toEqual(["priced", "unpriced"]);
  });

  // Last, because the router then rests this provider.
  it("waits out a rate limit before calling an answer failed", async () => {
    const { id } = (await call("POST", "/v1/lab/sets", { ...set, cases: [set.cases[0]] })).json().set;
    const before = fake.calls.length;
    const run = await finished((await call("POST", `/v1/lab/sets/${id}/runs`, { models: ["openrouter:rate-limited"] })).json().run.id);
    expect(fake.calls.slice(before).filter((c) => c.model === "rate-limited").length).toBeGreaterThan(1);
    expect(run.answers).toEqual([expect.objectContaining({ score: null, error: expect.any(String) })]);
  });
});
