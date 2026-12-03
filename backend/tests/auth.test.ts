import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { ApiErrorEnvelopeSchema, AuthResponseSchema, SessionListResponseSchema } from "@pexveth/api-contracts";
import { queryRows } from "../database/client";
import { createTestContext, type TestContext } from "./helpers";

const device = { name: "Test PC", platform: "windows" as const, appVersion: "0.1.0" };
const password = "a-strong-password-123";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext({ AUTH_MAX_ATTEMPTS: "3" });
});
afterAll(async () => {
  await ctx.close();
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function register(email: string) {
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password, device } });
  return { res, body: AuthResponseSchema.parse(res.json()) };
}

function login(email: string, pw = password, dev: object = device) {
  return ctx.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: pw, device: dev } });
}

const me = (token: string) => ctx.app.inject({ method: "GET", url: "/v1/auth/me", headers: bearer(token) });

describe("auth", () => {
  it("registers, normalises email, and never stores plaintext secrets", async () => {
    const { res, body } = await register("  Ada@Example.COM ");
    expect(res.statusCode).toBe(201);
    expect(body.user.email).toBe("ada@example.com");
    const rows = await queryRows<{ password_hash: string }>(ctx.database.db, sql`select password_hash from users`);
    expect(rows[0]?.password_hash).toMatch(/^scrypt\$/);
    expect(JSON.stringify(rows)).not.toContain(password);
    const sessions = await queryRows<{ refresh_token_digest: string }>(
      ctx.database.db,
      sql`select refresh_token_digest from sessions`,
    );
    expect(sessions[0]?.refresh_token_digest).not.toBe(body.tokens.refreshToken);
  });

  it("rejects duplicate emails case-insensitively", async () => {
    await register("dup@example.com");
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email: "DUP@example.com", password, device },
    });
    expect(res.statusCode).toBe(409);
    expect(ApiErrorEnvelopeSchema.parse(res.json()).error.code).toBe("conflict");
  });

  it("validates input with field-level issues", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email: "nope", password: "short", device },
    });
    expect(res.statusCode).toBe(400);
    const issues = ApiErrorEnvelopeSchema.parse(res.json()).error.details?.issues as { path: string }[];
    expect(issues.map((i) => i.path)).toEqual(expect.arrayContaining(["/email", "/password"]));
  });

  it("logs in, serves /me, and answers unknown email and wrong password identically", async () => {
    await register("grace@example.com");
    const ok = await login("grace@example.com");
    expect(ok.statusCode).toBe(200);
    const { tokens } = AuthResponseSchema.parse(ok.json());
    expect((await me(tokens.accessToken)).json().user.email).toBe("grace@example.com");

    const wrong = await login("grace@example.com", "wrong-password-x");
    const unknown = await login("nobody@example.com", "wrong-password-x");
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
  });

  it("rate limits repeated failures per email and IP", async () => {
    await register("limit@example.com");
    for (let i = 0; i < 3; i++) expect((await login("limit@example.com", "wrong-password-x")).statusCode).toBe(401);
    const limited = await login("limit@example.com", "wrong-password-x");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("requires a valid bearer token", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/v1/auth/me" })).statusCode).toBe(401);
    expect((await me("pva.e30.AAAA")).statusCode).toBe(401);
  });

  it("rotates refresh tokens and revokes the session when an old token is replayed", async () => {
    const { body } = await register("rotate@example.com");
    const refresh = (refreshToken: string) =>
      ctx.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: { refreshToken } });

    const first = await refresh(body.tokens.refreshToken);
    expect(first.statusCode).toBe(200);
    const rotated = AuthResponseSchema.parse(first.json()).tokens;
    expect(rotated.refreshToken).not.toBe(body.tokens.refreshToken);
    expect(rotated.sessionId).toBe(body.tokens.sessionId);

    expect((await refresh(body.tokens.refreshToken)).statusCode).toBe(401);
    // The replay revoked the session, so the legitimate holder is signed out too.
    expect((await me(rotated.accessToken)).statusCode).toBe(401);
    expect((await refresh(rotated.refreshToken)).statusCode).toBe(401);
    const audit = await queryRows<{ action: string }>(
      ctx.database.db,
      sql`select action from audit_events where action = 'auth.refresh_reuse_detected'`,
    );
    expect(audit).toHaveLength(1);
  });

  it("lists sessions, revokes another device, refuses foreign sessions, and logs out", async () => {
    const { body: a } = await register("multi@example.com");
    const b = AuthResponseSchema.parse((await login("multi@example.com", password, { name: "Laptop", platform: "windows" })).json());

    const list = SessionListResponseSchema.parse(
      (await ctx.app.inject({ method: "GET", url: "/v1/auth/sessions", headers: bearer(a.tokens.accessToken) })).json(),
    );
    expect(list.sessions).toHaveLength(2);
    expect(list.sessions.filter((s) => s.current).map((s) => s.id)).toEqual([a.tokens.sessionId]);

    const revoke = await ctx.app.inject({
      method: "DELETE",
      url: `/v1/auth/sessions/${b.tokens.sessionId}`,
      headers: bearer(a.tokens.accessToken),
    });
    expect(revoke.statusCode).toBe(204);
    expect((await me(b.tokens.accessToken)).statusCode).toBe(401);

    const { body: other } = await register("other@example.com");
    const foreign = await ctx.app.inject({
      method: "DELETE",
      url: `/v1/auth/sessions/${other.tokens.sessionId}`,
      headers: bearer(a.tokens.accessToken),
    });
    expect(foreign.statusCode).toBe(404);

    const logout = await ctx.app.inject({ method: "POST", url: "/v1/auth/logout", headers: bearer(a.tokens.accessToken) });
    expect(logout.statusCode).toBe(204);
    expect((await me(a.tokens.accessToken)).statusCode).toBe(401);
  });

  it("never echoes credentials in error responses", async () => {
    const res = await login("grace@example.com", "secret-wrong-pass");
    expect(res.body).not.toContain("secret-wrong-pass");
  });
});
