import { afterAll, beforeAll, expect, it } from "vitest";
import { AuthResponseSchema, ConnectionListResponseSchema, githubRepoOf } from "@pexveth/api-contracts";
import { connections } from "../database/schema";
import { createTestContext, type TestContext } from "./helpers";

const TOKEN = "github_pat_abcdefghijklmnop123";
const asked: { method: string; path: string; auth: string; body: unknown }[] = [];
const issue = (number: number, more = {}) => ({ number, title: `Issue ${number}`, body: "It breaks", user: { login: "sam" }, labels: [{ name: "bug" }, "old"], comments: 1, html_url: `https://github.com/o/r/issues/${number}`, updated_at: "2026-12-01T00:00:00Z", ...more });
const fetchImpl = (async (url: string, init: RequestInit) => {
  const { pathname } = new URL(url);
  const auth = (init.headers as Record<string, string>).authorization!;
  asked.push({ method: init.method!, path: pathname, auth, body: init.body ? JSON.parse(init.body as string) : null });
  const reply = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  if (auth !== `Bearer ${TOKEN}`) return reply({ message: "Bad credentials" }, 401);
  if (pathname === "/user") return reply({ login: "ada" });
  if (pathname === "/repos/o/r") return reply({ default_branch: "trunk" });
  if (pathname === "/repos/o/r/issues") return reply([issue(7), issue(8, { pull_request: {} })]);
  if (pathname === "/repos/o/r/issues/7") return reply(issue(7));
  if (pathname === "/repos/o/r/issues/7/comments") return reply([{ user: null, body: "Same here" }]);
  if (pathname === "/repos/o/r/pulls") return (JSON.parse(init.body as string) as { head: string }).head === "same" ? reply({ message: "Validation Failed", errors: [{ message: "No commits between trunk and same" }] }, 422) : reply({ number: 9, html_url: "https://github.com/o/r/pull/9" }, 201);
  if (pathname === "/repos/o/busy/issues") return reply({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" });
  return reply({ message: "Not Found" }, 404);
}) as unknown as typeof fetch;

let ctx: TestContext;
let ada: { authorization: string };
let bob: { authorization: string };
beforeAll(async () => {
  ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, { connectionOptions: { fetchImpl } });
  const register = async (email: string) => {
    const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
    return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
  };
  ada = await register("ada@example.com");
  bob = await register("bob@example.com");
});
afterAll(() => ctx.close());
const call = (method: "GET" | "POST", url: string, payload?: object, headers = ada) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

it("connects with a working token only, sealed and never shown", async () => {
  const bad = await call("POST", "/v1/connections", { kind: "github", token: "github_pat_wrongwrongwrongwrong" });
  expect(bad.json().error.message).toContain("didn't accept the token");
  expect((await call("GET", "/v1/github/issues?repo=o/r")).json().error.message).toContain("isn't connected");
  expect((await call("POST", "/v1/connections", { kind: "github", token: TOKEN })).statusCode).toBe(201);
  expect((await call("POST", "/v1/connections", { kind: "github", token: TOKEN })).statusCode).toBe(409);
  const list = await call("GET", "/v1/connections");
  expect(ConnectionListResponseSchema.parse(list.json()).connections).toMatchObject([{ kind: "github", detail: "ada" }]);
  expect(list.body + JSON.stringify(await ctx.database.db.select().from(connections))).not.toContain(TOKEN);
});

it("lists issues without pull requests, and reads one with its comments", async () => {
  expect((await call("GET", "/v1/github/issues?repo=o/r")).json().issues).toMatchObject([{ number: 7, author: "sam", labels: ["bug", "old"] }]);
  expect((await call("GET", "/v1/github/issues/7?repo=o/r")).json().issue).toMatchObject({ body: "It breaks", thread: [{ author: "ghost", body: "Same here" }] });
  // Another person on this PC has no access through Ada's token.
  expect((await call("GET", "/v1/github/issues?repo=o/r", undefined, bob)).statusCode).toBe(404);
});

it("opens a draft against the default branch, and says why GitHub refused", async () => {
  const pr = { repo: "o/r", head: "agent/fast-1", title: "Fix it", body: "Closes #7" };
  expect((await call("POST", "/v1/github/pulls", pr)).json()).toEqual({ number: 9, url: "https://github.com/o/r/pull/9" });
  expect(asked.at(-1)).toMatchObject({ method: "POST", body: { base: "trunk", head: "agent/fast-1", draft: true } });
  expect((await call("POST", "/v1/github/pulls", { ...pr, head: "same" })).json().error.message).toContain("No commits between");
  expect((await call("GET", "/v1/github/issues?repo=o/hidden")).json().error.message).toContain("token includes this repository");
  expect((await call("GET", "/v1/github/issues?repo=o/busy")).statusCode).toBe(429);
  const before = asked.length;
  for (const repo of ["o/../../user", "o", "o/r?x=1", "..%2F..%2Fuser"]) expect((await call("GET", `/v1/github/issues?repo=${encodeURIComponent(repo)}`)).statusCode).toBe(400);
  expect((await call("GET", "/v1/github/issues/7%2Fx?repo=o/r")).statusCode).toBe(400);
  expect(asked).toHaveLength(before);
});

it("knows a GitHub project from its remote", () => {
  for (const url of ["https://github.com/o/r.git", "https://x@github.com/o/r", "git@github.com:o/r.git", "ssh://git@github.com/o/r/"]) expect([url, githubRepoOf(url)]).toEqual([url, "o/r"]);
  for (const url of [null, "https://gitlab.com/o/r", "https://evil.com/github.com/o/r", "https://github.com.evil.com/o/r"]) expect(githubRepoOf(url)).toBeNull();
});
