import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, CompactStorageResponseSchema, StorageReportSchema } from "@pexveth/api-contracts";
import { auditEvents } from "../database/schema";
import { createTestContext, type TestContext } from "./helpers";

const dir = mkdtempSync(join(tmpdir(), "pv-storage-"));
let pc: TestContext;
let server: TestContext;

const register = async (c: TestContext, email: string) => {
  const res = await c.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  const body = AuthResponseSchema.parse(res.json());
  return { headers: { authorization: `Bearer ${body.tokens.accessToken}` }, id: body.user.id };
};

beforeAll(async () => {
  [pc, server] = await Promise.all([createTestContext({ MCP_ENABLED: "true", PGLITE_DATA_DIR: join(dir, "db") }), createTestContext()]);
});
afterAll(async () => {
  await Promise.all([pc.close(), server.close()]);
  rmSync(dir, { recursive: true, force: true });
});

describe("storage", () => {
  it("counts only this account's things, compacts, and clears old activity but never recent", async () => {
    const me = await register(pc, "me@example.com");
    const other = await register(pc, "other@example.com");
    const big = "x".repeat(20_000);
    const seed = { user: big, assistant: "ok", modelRef: "groq:x" };
    for (let i = 0; i < 3; i++) await pc.app.inject({ method: "POST", url: "/v1/conversations", headers: me.headers, payload: { title: `Chat ${i}`, seed } });
    await pc.app.inject({ method: "POST", url: "/v1/conversations", headers: other.headers, payload: { title: "Theirs", seed } });

    const report = StorageReportSchema.parse((await pc.app.inject({ method: "GET", url: "/v1/storage", headers: me.headers })).json());
    const chats = report.usage.find((u) => u.category === "chats")!;
    expect(report.available).toBe(true);
    expect(chats.items).toBe(3 + 6); // 3 chats, 2 messages each
    expect(chats.bytes).toBeGreaterThan(0);
    expect(report.diskBytes).toBeGreaterThan(0);
    expect(report.logBytes).toBeGreaterThan(0);
    expect(report.logBytes!).toBeLessThan(report.diskBytes!);
    expect(report.usage.map((u) => u.category)).toEqual(["chats", "images", "agents", "projects", "meaning", "memories", "apiLog", "activity", "other"]);

    // Old and recent activity for me, old activity for someone else.
    const day = 86_400_000;
    await pc.database.db.insert(auditEvents).values([
      { id: "audit_old1", userId: me.id, actor: "user", action: "t.old", createdAt: new Date(Date.now() - 400 * day) },
      { id: "audit_old2", userId: me.id, actor: "user", action: "t.old", createdAt: new Date(Date.now() - 100 * day) },
      { id: "audit_recent", userId: me.id, actor: "user", action: "t.recent", createdAt: new Date(Date.now() - 5 * day) },
      { id: "audit_theirs", userId: other.id, actor: "user", action: "t.old", createdAt: new Date(Date.now() - 400 * day) },
    ]);
    expect((await pc.app.inject({ method: "POST", url: "/v1/storage/audit/clear", headers: me.headers, payload: { olderThanDays: 7 } })).statusCode).toBe(400);
    const cleared = await pc.app.inject({ method: "POST", url: "/v1/storage/audit/clear", headers: me.headers, payload: { olderThanDays: 90 } });
    expect(cleared.json()).toEqual({ removed: 2 });
    const left = (await pc.database.db.select({ id: auditEvents.id, action: auditEvents.action }).from(auditEvents)).map((r) => r.id);
    expect(left).toContain("audit_recent");
    expect(left).toContain("audit_theirs");
    expect(left).not.toContain("audit_old1");

    // Deleting chats then compacting gives the space back.
    const list = (await pc.app.inject({ method: "GET", url: "/v1/conversations", headers: me.headers })).json().conversations as { id: string }[];
    for (const c of list) await pc.app.inject({ method: "DELETE", url: `/v1/conversations/${c.id}`, headers: me.headers });
    const compacted = CompactStorageResponseSchema.parse((await pc.app.inject({ method: "POST", url: "/v1/storage/compact", headers: me.headers })).json());
    // Three 20 KB chats were deleted; rewriting the tables must give that space back.
    expect(compacted.afterBytes!).toBeLessThan(compacted.beforeBytes!);
    const after = StorageReportSchema.parse((await pc.app.inject({ method: "GET", url: "/v1/storage", headers: me.headers })).json());
    expect(after.usage.find((u) => u.category === "chats")!.items).toBe(0);
    // The clearing and the compacting are both recorded.
    const actions = (await pc.database.db.select({ action: auditEvents.action }).from(auditEvents)).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["storage.activity_cleared", "storage.compacted"]));
  }, 180_000); // A real database on disk, rewritten by VACUUM FULL: slow on a busy PC.

  it("reports on a server, but won't compact or clear there", async () => {
    const me = await register(server, "me@example.com");
    const report = StorageReportSchema.parse((await server.app.inject({ method: "GET", url: "/v1/storage", headers: me.headers })).json());
    expect(report.available).toBe(false);
    expect(report.diskBytes).toBeNull();
    expect(report.logBytes).toBeNull();
    expect((await server.app.inject({ method: "POST", url: "/v1/storage/compact", headers: me.headers })).statusCode).toBe(403);
    expect((await server.app.inject({ method: "POST", url: "/v1/storage/audit/clear", headers: me.headers, payload: { olderThanDays: 90 } })).statusCode).toBe(403);
    expect((await server.app.inject({ method: "GET", url: "/v1/storage" })).statusCode).toBe(401);
  });
});
