import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, WorkflowRunSchema, WorkflowSchema, type WorkflowEdge, type WorkflowNode, type WorkflowRun } from "@pexveth/api-contracts";
import { loadConfig } from "../core/config";
import { Vault } from "../core/vault";
import { workflowRuns, workflows } from "../database/schema";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { ProviderRegistry } from "../providers/registry";
import { ChatRouter } from "../providers/router";
import { ConversationService } from "../services/chat/service";
import { SemanticIndex } from "../services/project-management/semantic";
import { BrowserService } from "../services/browser/service";
import { ConnectionService } from "../services/connections/service";
import { ImageService } from "../services/images/service";
import { checkGraph, order } from "../services/workflows/graph";
import { runCode } from "../services/workflows/sandbox";
import { compare, extractJson } from "../services/workflows/steps";
import { nextRun, WorkflowService } from "../services/workflows/service";
import { render } from "../services/workflows/template";
import { startFakeMail, type FakeMail } from "./fixtures/fake-mail-server";
import { startFakeProvider, type FakeProvider } from "./fixtures/fake-openai-server";
import { createTestContext, type TestContext } from "./helpers";

let mail: FakeMail;
let fake: FakeProvider;
let ctx: TestContext;
let me: { authorization: string };
let other: { authorization: string };
const seen: { url: string; auth?: string; body: string }[] = [];
const site = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({ url: req.url ?? "", ...(req.headers.authorization ? { auth: req.headers.authorization } : {}), body });
    if (req.url === "/fail") return res.writeHead(500).end("nope");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ price: 42, items: ["a", "b"] }));
  });
});
let siteUrl = "";

const register = async (email: string) => {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};

beforeAll(async () => {
  [mail, fake] = await Promise.all([startFakeMail(), startFakeProvider()]);
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
  ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, {
    providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
    routerOptions: { sleep: async () => {}, maxRetries: 0 },
    connectionOptions: { plainMail: true },
  });
  me = await register("me@example.com");
  other = await register("other@example.com");
  const made = await call("POST", "/v1/connections", { kind: "email", name: "Ada", email: "ada@example.com", password: "app-password", imapHost: "127.0.0.1", imapPort: mail.imapPort, smtpHost: "127.0.0.1", smtpPort: mail.smtpPort });
  expect(made.statusCode).toBe(201);
});
afterAll(async () => {
  await ctx.close();
  await Promise.all([mail.close(), fake.close(), new Promise((r) => site.close(r))]);
});

const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, headers = me) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
let n = 0;
const node = (type: string, key: string, config: object = {}): WorkflowNode => ({ id: `n${++n}`, key, name: key, type, x: 0, y: n * 100, config }) as WorkflowNode;
const edge = (from: WorkflowNode, to: WorkflowNode, branch?: WorkflowEdge["branch"]): WorkflowEdge => ({ from: from.id, to: to.id, ...(branch ? { branch } : {}) });
const save = async (name: string, nodes: WorkflowNode[], edges: WorkflowEdge[], enabled = false) => {
  const res = await call("POST", "/v1/workflows", { name, enabled, graph: { nodes, edges } });
  expect(res.statusCode, res.body).toBe(201);
  return WorkflowSchema.parse(res.json().workflow);
};
/** Waits until the run stops moving (finished or paused). */
const finished = async (runId: string): Promise<WorkflowRun> => {
  let run: WorkflowRun;
  await expect
    .poll(async () => {
      run = WorkflowRunSchema.parse((await call("GET", `/v1/workflow-runs/${runId}`)).json().run);
      return run.status;
    }, { timeout: 20_000 })
    .not.toBe("running");
  return run!;
};
const runNow = async (id: string, input: object = {}) => {
  const res = await call("POST", `/v1/workflows/${id}/run`, { input });
  expect(res.statusCode, res.body).toBe(202);
  return finished(res.json().run.id);
};
const stepOf = (run: WorkflowRun, n: WorkflowNode) => run.steps.find((s) => s.nodeId === n.id);

describe("workflow pieces", () => {
  it("fills placeholders, compares, reads JSON and orders steps", () => {
    expect(render("Hi {{trigger.body.name}}, {{x.items.1}} {{x.missing}}{{x.constructor}}", { trigger: { body: { name: "Ada" } }, x: { items: ["a", "b"] } })).toBe("Hi Ada, b ");
    expect(render("{{x}}", { x: { a: 1 } })).toBe('{"a":1}');
    expect(compare("greater", "42", "10")).toBe(true);
    expect(compare("contains", "Hello World", "world")).toBe(true);
    expect(compare("is_empty", "[]", "")).toBe(true);
    expect(compare("matches", "order #123", "#\\d+")).toBe(true);
    expect(() => compare("greater", "abc", "1")).toThrow(/numbers/);
    expect(extractJson('Sure! ```json\n{"a":1}\n``` done')).toEqual({ a: 1 });
    expect(extractJson('Here: {"a": [1]} hope that helps')).toEqual({ a: [1] });
    const t = node("trigger.manual", "start");
    const a = node("set", "a", { fields: [] });
    const b = node("set", "b", { fields: [] });
    expect(order({ nodes: [b, a, t], edges: [edge(t, a), edge(a, b)] }).map((x) => x.key)).toEqual(["start", "a", "b"]);
    expect(() => checkGraph({ nodes: [t, a, b], edges: [edge(t, a), edge(a, b), edge(b, a)] })).toThrow(/loop/);
    expect(() => checkGraph({ nodes: [a], edges: [] })).toThrow(/trigger/);
    expect(() => checkGraph({ nodes: [t, node("set", "a", { fields: [] }), a], edges: [] })).toThrow(/called a/);
    const daily = node("trigger.schedule", "s", { mode: "daily", time: "08:30" });
    const next = nextRun(daily, new Date(2026, 11, 25, 9, 0))!;
    expect([next.getDate(), next.getHours(), next.getMinutes()]).toEqual([26, 8, 30]);
    expect(nextRun(node("trigger.schedule", "s", { mode: "interval", minutes: 15 }), new Date(0))!.getTime()).toBe(15 * 60_000);
  });
});

describe("workflows", () => {
  it("runs AI, branches on a condition, and posts the answer to a chat", async () => {
    const t = node("trigger.manual", "start");
    const ai = node("ai", "mood", { prompt: 'SAY {"mood": "{{trigger.happy}}"}', model: "auto", json: true });
    const cond = node("condition", "is_happy", { left: "{{mood.json.mood}}", op: "equals", right: "yes" });
    const yes = node("chat.post", "cheer", { title: "Good news", content: "Mood was {{mood.json.mood}}" });
    const no = node("set", "sad", { fields: [{ key: "note", value: "not happy" }] });
    const wf = await save("Mood", [t, ai, cond, yes, no], [edge(t, ai), edge(ai, cond), edge(cond, yes, "true"), edge(cond, no, "false")]);

    const run = await runNow(wf.id, { happy: "yes" });
    expect(run.status, run.error ?? "").toBe("succeeded");
    expect(stepOf(run, ai)?.output).toMatchObject({ json: { mood: "yes" } });
    expect(stepOf(run, cond)?.output).toMatchObject({ result: true });
    expect(stepOf(run, no)?.status).toBe("skipped");
    const chatId = (stepOf(run, yes)?.output as { conversationId: string }).conversationId;
    const chat = (await call("GET", `/v1/conversations/${chatId}`)).json();
    expect(chat.messages.at(-1).content).toBe("Mood was yes");
    // A JSON-only answer is asked for in the system message.
    expect(fake.calls.at(-1)?.messages?.[0]).toMatchObject({ role: "system", content: expect.stringContaining("JSON only") });

    const sad = await runNow(wf.id, { happy: "no" });
    expect(stepOf(sad, yes)?.status).toBe("skipped");
    expect(stepOf(sad, no)?.output).toEqual({ note: "not happy" });

    // Another account can't see or start it.
    expect((await call("GET", `/v1/workflows/${wf.id}`, undefined, other)).statusCode).toBe(404);
    expect((await call("POST", `/v1/workflows/${wf.id}/run`, {}, other)).statusCode).toBe(404);
  });

  it("calls a web address with a sealed header it never shows again, and stops on a failure", async () => {
    const t = node("trigger.manual", "start");
    const http = node("http", "price", { method: "POST", url: `${siteUrl}/api?q={{trigger.q}}`, headers: [{ name: "Authorization", value: "Bearer sk-secret-123" }], body: '{"q":"{{trigger.q}}"}' });
    const cond = node("condition", "cheap", { left: "{{price.body.price}}", op: "less", right: "50" });
    const wf = await save("Price", [t, http, cond], [edge(t, http), edge(http, cond)]);
    expect(JSON.stringify(wf)).not.toContain("sk-secret");
    expect(JSON.stringify(await ctx.database.db.select().from(workflows))).not.toContain("sk-secret");

    const run = await runNow(wf.id, { q: "tea" });
    expect(run.status, run.error ?? "").toBe("succeeded");
    expect(seen.at(-1)).toEqual({ url: "/api?q=tea", auth: "Bearer sk-secret-123", body: '{"q":"tea"}' });
    expect(stepOf(run, cond)?.output).toMatchObject({ result: true });

    // Saving again with `keep` reuses the sealed value; without it a value is required.
    const kept = { ...http, config: { ...http.config, headers: [{ name: "Authorization", keep: true }] } } as WorkflowNode;
    expect((await call("PUT", `/v1/workflows/${wf.id}`, { name: "Price", graph: { nodes: [t, kept, cond], edges: wf.graph.edges } })).statusCode).toBe(200);
    expect((await runNow(wf.id, { q: "x" })).status).toBe("succeeded");
    expect(seen.at(-1)?.auth).toBe("Bearer sk-secret-123");
    const blank = { ...http, config: { ...http.config, headers: [{ name: "Authorization" }] } } as WorkflowNode;
    expect((await call("PUT", `/v1/workflows/${wf.id}`, { name: "Price", graph: { nodes: [t, blank, cond], edges: wf.graph.edges } })).statusCode).toBe(400);

    const bad = node("http", "fail", { method: "GET", url: `${siteUrl}/fail`, headers: [] });
    const after = node("set", "after", { fields: [] });
    const go = node("trigger.manual", "go");
    const wf2 = await save("Fails", [go, bad, after], [edge(go, bad), edge(bad, after)]);
    const failed = await runNow(wf2.id);
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("answered 500");
    expect(stepOf(failed, after)).toBeUndefined();
  });

  it("waits for approval, and sends email only after a yes unless the address is pre-approved", async () => {
    const t = node("trigger.manual", "start");
    const ask = node("approval", "check", { message: "Send the report to {{trigger.to}}?" });
    const send = node("email.send", "send", { to: "{{trigger.to}}", subject: "Report", body: "All good.", sendWithoutAsking: ["boss@example.com"] });
    const wf = await save("Report", [t, ask, send], [edge(t, ask), edge(ask, send)]);

    const first = await runNow(wf.id, { to: "friend@example.com" });
    expect(first.status).toBe("waiting");
    expect(stepOf(first, ask)?.ask).toBe("Send the report to friend@example.com?");
    const afterYes = WorkflowRunSchema.parse((await call("POST", `/v1/workflow-runs/${first.id}/decide`, { approve: true })).json().run);
    const paused = await finished(afterYes.id);
    // Not pre-approved: the letter itself must be approved too, shown in full.
    expect(paused.status).toBe("waiting");
    expect(stepOf(paused, send)?.ask).toBe("Send from ada@example.com to friend@example.com\nSubject: Report\n\nAll good.");
    expect(mail.sent).toHaveLength(0);
    expect((await call("POST", `/v1/workflow-runs/${first.id}/decide`, { approve: true }, other)).statusCode).toBe(404);
    await call("POST", `/v1/workflow-runs/${first.id}/decide`, { approve: true });
    const done = await finished(first.id);
    expect(done.status).toBe("succeeded");
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toEqual(["friend@example.com"]);
    expect((await call("POST", `/v1/workflow-runs/${first.id}/decide`, { approve: true })).statusCode).toBe(409);

    const t2 = node("trigger.manual", "go");
    const inbox = node("email.list", "inbox", { days: 365, limit: 5 });
    const listed = await runNow((await save("Inbox", [t2, inbox], [edge(t2, inbox)])).id);
    expect(stepOf(listed, inbox)?.output).toMatchObject({ account: "ada@example.com", count: 2, messages: expect.arrayContaining([expect.objectContaining({ uid: 9, subject: "Lunch?" })]) });

    const boss = await runNow(wf.id, { to: "boss@example.com" });
    await call("POST", `/v1/workflow-runs/${boss.id}/decide`, { approve: true });
    expect((await finished(boss.id)).status).toBe("succeeded");
    expect(mail.sent).toHaveLength(2);

    const refused = await runNow(wf.id, { to: "x@example.com" });
    const no = WorkflowRunSchema.parse((await call("POST", `/v1/workflow-runs/${refused.id}/decide`, { approve: false })).json().run);
    expect(no.status).toBe("cancelled");
    expect(mail.sent).toHaveLength(2);
  });

  it("starts from its secret webhook address only while turned on", async () => {
    const t = node("trigger.webhook", "hook");
    const set = node("set", "echo", { fields: [{ key: "got", value: "{{trigger.body.order}}" }] });
    const wf = await save("Hook", [t, set], [edge(t, set)], false);
    const { url } = (await call("POST", `/v1/workflows/${wf.id}/hook`)).json();
    const path = new URL(url).pathname;
    expect(path).toMatch(/^\/hooks\/[\w-]{30,}$/);
    expect((await call("POST", `/v1/workflows/${wf.id}/hook`)).json().url).toBe(url);

    expect((await ctx.app.inject({ method: "POST", url: path, payload: { order: 7 } })).statusCode).toBe(409);
    await call("PUT", `/v1/workflows/${wf.id}`, { name: "Hook", enabled: true, graph: wf.graph });
    const res = await ctx.app.inject({ method: "POST", url: path, payload: { order: 7 } });
    expect(res.statusCode).toBe(202);
    const run = await finished(res.json().runId);
    expect(stepOf(run, set)?.output).toEqual({ got: "7" });
    expect((await ctx.app.inject({ method: "POST", url: "/hooks/not-a-real-token-at-all-xx" })).statusCode).toBe(404);

    const renewed = (await call("POST", `/v1/workflows/${wf.id}/hook?renew=1`)).json().url;
    expect(renewed).not.toBe(url);
    expect((await ctx.app.inject({ method: "POST", url: path })).statusCode).toBe(404);
  });

  it("runs on schedule, resumes after a wait, and starts on new email", async () => {
    let clock = new Date("2026-12-25T10:00:00Z");
    const db = ctx.database.db;
    const vault = new Vault({});
    const registry = new ProviderRegistry([]);
    const service = new WorkflowService(
      {
        db,
        vault,
        router: new ChatRouter(registry),
        conversations: new ConversationService(db, new SemanticIndex(db, registry)),
        connections: new ConnectionService(db, vault, true, { plainMail: true }),
        images: new ImageService(loadConfig({ NODE_ENV: "test", LOCAL_PROVIDERS: "false" })),
        browser: new BrowserService(false, { dir: "" }),
        log: { warn: () => {}, error: () => {} },
        now: () => clock,
      },
      true,
    );
    const t = node("trigger.schedule", "every", { mode: "interval", minutes: 30 });
    const wait = node("wait", "pause", { minutes: 10 });
    const set = node("set", "done", { fields: [{ key: "at", value: "{{trigger.firedAt}}" }] });
    const wf = await save("Timer", [t, wait, set], [edge(t, wait), edge(wait, set)], true);
    await db.update(workflows).set({ nextRunAt: new Date("2026-12-25T09:59:00Z") }).where(eq(workflows.id, wf.id));

    await service.tick();
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, wf.id));
    await service.settle(run!.id);
    const paused = await service.run((await db.select({ o: workflows.ownerId }).from(workflows).where(eq(workflows.id, wf.id)))[0]!.o, run!.id);
    expect(paused.status).toBe("waiting");
    expect(paused.resumeAt).toBe("2026-12-25T10:10:00.000Z");
    const [moved] = await db.select({ next: workflows.nextRunAt }).from(workflows).where(eq(workflows.id, wf.id));
    expect(moved!.next!.toISOString()).toBe("2026-12-25T10:30:00.000Z");

    clock = new Date("2026-12-25T10:11:00Z");
    await service.tick();
    await service.settle(run!.id);
    const [after] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, run!.id));
    expect(after!.status).toBe("succeeded");
    expect(after!.steps.find((s) => s.nodeId === set.id)?.output).toEqual({ at: "2026-12-25T10:00:00.000Z" });

    // New email: turning it on remembers the newest message, so only later ones start it.
    const et = node("trigger.email", "mail", { subject: "lunch" });
    const es = node("set", "who", { fields: [{ key: "from", value: "{{trigger.from}}" }, { key: "text", value: "{{trigger.text}}" }] });
    const ewf = await save("Mail", [et, es], [edge(et, es)], true);
    const [state] = await db.select({ s: workflows.triggerState }).from(workflows).where(eq(workflows.id, ewf.id));
    expect(state!.s?.lastUid).toBe(9);
    await db.update(workflows).set({ triggerState: { lastUid: 7, checkedAt: "2026-01-01T00:00:00Z" } }).where(eq(workflows.id, ewf.id));
    clock = new Date("2026-12-25T10:20:00Z");
    await service.tick();
    const mailRuns = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, ewf.id));
    expect(mailRuns).toHaveLength(1);
    await service.settle(mailRuns[0]!.id);
    const [mr] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, mailRuns[0]!.id));
    expect(mr!.steps.find((s) => s.nodeId === es.id)?.output).toMatchObject({ from: expect.stringContaining("cy@example.com"), text: expect.stringContaining("Are you free at") });
    // Checked again within five minutes: nothing new is started.
    await service.tick();
    expect(await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, ewf.id))).toHaveLength(1);
    await service.stop();
  });

  it("is refused on a shared server", async () => {
    const shared = await createTestContext();
    try {
      const res = await shared.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "s@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
      const headers = { authorization: `Bearer ${res.json().tokens.accessToken}` };
      expect((await shared.app.inject({ method: "GET", url: "/v1/workflows", headers })).json()).toEqual({ workflows: [], available: false });
      const t = node("trigger.manual", "start");
      expect((await shared.app.inject({ method: "POST", url: "/v1/workflows", headers, payload: { name: "x", graph: { nodes: [t], edges: [] } } })).statusCode).toBe(403);
    } finally {
      await shared.close();
    }
  });
});

describe("code and repeats", () => {
  it("runs code on earlier results, away from everything else", async () => {
    expect(await runCode("console.log('hi', data.a); return { total: data.a.n * 2 };", { a: { n: 21 } })).toEqual({ result: { total: 42 }, logs: 'hi {"n":21}' });
    expect((await runCode("return [typeof process, typeof require, typeof fetch, typeof globalThis.setTimeout, typeof WebAssembly];", {})).result).toEqual(Array(5).fill("undefined"));
    await expect(runCode("const x = 1;\nreturn data.missing.name;", {})).rejects.toThrow(/line 2/);
    await expect(runCode("for (;;) {}", {}, 100)).rejects.toThrow(/never ends/);
    // Also inside one that backtracks for ever.
    await expect(runCode("return /^(a+)+$/.test('a'.repeat(40) + '!');", {}, 100)).rejects.toThrow(/never ends/);
    expect(await Promise.all([1, 2, 3].map((n) => runCode("return data.n;", { n })))).toEqual([1, 2, 3].map((n) => ({ result: n, logs: "" })));
    await expect(runCode("return import('fs');", {})).rejects.toThrow();
    await expect(runCode("return new Uint8Array(1e8).length;", {})).rejects.toThrow(/memory/);
    // Still well after a run that used everything up, and nothing leaks from one run to the next.
    await runCode("globalThis.left = 1; Object.prototype.bad = 1; return 1;", {});
    expect((await runCode("return [typeof left, typeof {}.bad];", {})).result).toEqual(["undefined", "undefined"]);
  });

  it("does the inner steps for every item and gives the results to what follows", async () => {
    const t = node("trigger.manual", "trigger");
    const make = node("code", "make", { code: "return [1, 2, 3].map((n) => ({ n }));" });
    const each = node("each", "row", { list: "{{make.result}}" });
    const odd = node("condition", "odd", { left: "{{row.item.n}}", op: "equals", right: "2" });
    const big = node("code", "big", { code: "return data.row.item.n * 100 + data.row.index;" });
    const sum = node("code", "sum", { code: "return data.row.results.map((r) => r.result);" });
    const wf = await save("Loop", [t, make, each, odd, big, sum], [edge(t, make), edge(make, each), edge(each, odd, "each"), edge(odd, big, "false"), edge(each, sum, "done")]);
    const run = await finished(WorkflowRunSchema.parse((await call("POST", `/v1/workflows/${wf.id}/run`, { input: {} })).json().run).id);
    expect(run.status, JSON.stringify(run)).toBe("succeeded");
    // The second item went the other way, so its last result is the condition's.
    expect(run.steps.find((s) => s.nodeId === sum.id)?.output).toEqual({ result: [100, true, 302] });
    expect(run.steps.find((s) => s.nodeId === big.id)?.output).toEqual({ result: 302 });
  });

  it("stops at a failed item, or carries on and says which failed", async () => {
    const t = node("trigger.manual", "trigger");
    const flow = async (keepGoing: boolean, list: string) => {
      const each = node("each", "row", { list, keepGoing });
      const get = node("http", "get", { method: "GET", url: `${siteUrl}{{row.item}}` });
      const wf = await save(`Keep ${keepGoing} ${list.length}`, [t, each, get], [edge(t, each), edge(each, get, "each")]);
      const run = await finished(WorkflowRunSchema.parse((await call("POST", `/v1/workflows/${wf.id}/run`, { input: {} })).json().run).id);
      return { run, out: run.steps.find((s) => s.nodeId === each.id), inner: run.steps.find((s) => s.nodeId === get.id) };
    };
    const kept = await flow(true, "/ok\n/fail\n/ok");
    expect(kept.run.status).toBe("succeeded");
    expect(kept.out?.output).toMatchObject({ count: 3, failed: 1, results: [{ status: 200 }, { item: "/fail", error: expect.stringContaining("500") }, { status: 200 }] });
    const stopped = await flow(false, "/ok\n/fail\n/ok");
    expect(stopped.run.status).toBe("failed");
    expect(stopped.run.error).toContain("Item 2 of 3");
    const empty = await flow(false, "{{trigger.nothing}}");
    expect(empty.run.status).toBe("succeeded");
    expect(empty.inner?.status).toBe("skipped");
  });

  it("makes a picture in a new chat", async () => {
    const t = node("trigger.manual", "trigger");
    const draw = node("picture", "draw", { prompt: "A {{trigger.what}}", maker: "sdwebui:gone", title: "Art" });
    const wf = await save("Draw", [t, draw], [edge(t, draw)]);
    const run = await finished(WorkflowRunSchema.parse((await call("POST", `/v1/workflows/${wf.id}/run`, { input: { what: "kite" } })).json().run).id);
    // Nothing on this machine makes pictures, so it fails in plain words and leaves no empty chat.
    expect(run.status).toBe("failed");
    expect(run.error).toContain("isn't available now");
    const chats = (await call("GET", "/v1/conversations")).json().conversations as { title: string }[];
    expect(chats.some((c) => c.title === "Art")).toBe(false);
  });

  it("refuses shapes a repeat can't run", () => {
    const t = node("trigger.manual", "trigger");
    const each = node("each", "row", { list: "a" });
    const inner = node("set", "inner", { fields: [] });
    const after = node("set", "after", { fields: [] });
    const graph = (nodes: WorkflowNode[], edges: WorkflowEdge[]) => () => checkGraph({ nodes, edges });
    expect(graph([t, each, inner, after], [edge(t, each), edge(each, inner, "each"), edge(each, after, "done")])).not.toThrow();
    expect(graph([t, each, inner], [edge(t, each), edge(each, inner)])).toThrow(/each item or afterwards/);
    expect(graph([t, each, inner, after], [edge(t, each), edge(each, inner, "each"), edge(inner, after), edge(each, after, "done")])).toThrow(/both inside/);
    expect(graph([t, each, inner], [edge(t, each), edge(t, inner), edge(each, inner, "each")])).toThrow(/nothing outside/);
    const wait = node("wait", "pause", { minutes: 1 });
    expect(graph([t, each, wait], [edge(t, each), edge(each, wait, "each")])).toThrow(/doesn't pause/);
    const again = node("each", "again", { list: "b" });
    expect(graph([t, each, again], [edge(t, each), edge(each, again, "each")])).toThrow(/inside another/);
  });
});
