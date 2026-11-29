import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiErrorEnvelopeSchema, HealthResponseSchema } from "@pexveth/api-contracts";
import { createTestContext, type TestContext } from "./helpers";

let ctx: TestContext;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});

describe("GET /health", () => {
  it("reports ok with a live database check, matching the shared contract", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = HealthResponseSchema.parse(res.json());
    expect(body.status).toBe("ok");
    expect(body.database).toMatchObject({ status: "ok", driver: "pglite" });
    expect(body.database.latencyMs).toBeTypeOf("number");
  });

  it("reports degraded (503) when the database is unreachable", async () => {
    const broken = await createTestContext();
    await broken.database.close();
    const res = await broken.app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(503);
    const body = HealthResponseSchema.parse(res.json());
    expect(body.status).toBe("degraded");
    expect(body.database.latencyMs).toBeNull();
    await broken.app.close();
  });
});

describe("request ids", () => {
  it("generates a request id when none is supplied", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health" });
    expect(res.headers["x-request-id"]).toMatch(/^req_[0-9A-Z]{26}$/);
  });

  it("echoes a well-formed client id", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health", headers: { "x-request-id": "client-abc-123" } });
    expect(res.headers["x-request-id"]).toBe("client-abc-123");
  });

  it("rejects a malformed client id (header injection / log forging)", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health", headers: { "x-request-id": "bad id\twith spaces" } });
    expect(res.headers["x-request-id"]).toMatch(/^req_/);
  });
});

describe("error envelope", () => {
  it("returns not_found in the shared envelope for unknown routes", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/nope?secret=1" });
    expect(res.statusCode).toBe(404);
    const body = ApiErrorEnvelopeSchema.parse(res.json());
    expect(body.error.code).toBe("not_found");
    expect(body.error.message).not.toContain("secret");
    expect(body.error.requestId).toBe(res.headers["x-request-id"]);
  });

  it("rejects oversized bodies with payload_too_large", async () => {
    const small = await createTestContext({ BODY_LIMIT_BYTES: "64" }, (app) => {
      app.post("/echo", async () => ({ ok: true }));
    });
    const res = await small.app.inject({
      method: "POST",
      url: "/echo",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ data: "x".repeat(200) }),
    });
    expect(res.statusCode).toBe(413);
    expect(ApiErrorEnvelopeSchema.parse(res.json()).error.code).toBe("payload_too_large");
    await small.close();
  });
});

describe("CORS", () => {
  it("allows the Tauri Windows origin", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health", headers: { origin: "http://tauri.localhost" } });
    expect(res.headers["access-control-allow-origin"]).toBe("http://tauri.localhost");
  });

  it("does not allow arbitrary origins", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/health", headers: { origin: "https://evil.example" } });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
