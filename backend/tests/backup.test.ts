import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AuthResponseSchema, BackupContentsSchema, BackupStateSchema, RecoveryCodesResponseSchema } from "@pexveth/api-contracts";
import { Vault } from "../core/vault";
import { backupSettings } from "../database/schema";
import { BackupService } from "../services/sync/backup";
import { createTestContext, type TestContext } from "./helpers";

const folder = mkdtempSync(join(tmpdir(), "pv-backup-"));
const passphrase = "correct horse battery";
const password = "a-strong-password-1";
const device = { name: "t", platform: "web" as const };
let pc: TestContext;
let fresh: TestContext;

beforeAll(async () => {
  [pc, fresh] = await Promise.all([createTestContext({ MCP_ENABLED: "true" }), createTestContext({ MCP_ENABLED: "true", AUTH_MAX_ATTEMPTS: "3" })]);
});
afterAll(async () => {
  await Promise.all([pc.close(), fresh.close()]);
  rmSync(folder, { recursive: true, force: true });
});

async function account(c: TestContext, email: string) {
  const body = AuthResponseSchema.parse((await c.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password, device } })).json());
  const headers = { authorization: `Bearer ${body.tokens.accessToken}` };
  const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => c.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  const titles = async () => (await call("GET", "/v1/conversations")).json().conversations.map((x: { title: string }) => x.title).sort();
  return { id: body.user.id, tokens: body.tokens, call, titles };
}

it("backs up, survives deletions and edits, and restores onto another PC", async () => {
  const me = await account(pc, "me@example.com");
  const seed = { user: "hello", assistant: "hi", modelRef: "groq:x" };
  const lost = (await me.call("POST", "/v1/conversations", { title: "Lost", seed })).json().conversation.id;
  const edited = (await me.call("POST", "/v1/conversations", { title: "Edited", seed })).json().conversation.id;
  await me.call("POST", "/v1/model-aliases", { name: "fast", description: "", models: ["groq:x"] });
  const graph = { nodes: [{ id: "t", key: "trigger", type: "trigger.manual", name: "Start", x: 0, y: 0, config: {} }], edges: [] };
  expect((await me.call("POST", "/v1/workflows", { name: "Digest", enabled: true, graph })).statusCode).toBeLessThan(300);

  expect((await me.call("PUT", "/v1/backup", { folder })).statusCode).toBe(400); // no passphrase yet
  expect((await me.call("PUT", "/v1/backup", { folder: join(folder, "missing"), passphrase })).statusCode).toBe(400);
  expect((await me.call("PUT", "/v1/backup", { folder, passphrase })).statusCode).toBe(200);
  const run = await me.call("POST", "/v1/backup/run");
  expect(run.statusCode).toBe(200);
  const { name } = run.json().file as { name: string };
  expect(readFileSync(join(folder, name)).toString("latin1")).not.toContain("Lost");
  expect(BackupStateSchema.parse((await me.call("GET", "/v1/backup")).json()).files.map((f) => f.name)).toEqual([name]);

  const which = { folder, name, passphrase };
  expect((await me.call("POST", "/v1/backup/preview", { ...which, passphrase: "wrong one" })).statusCode).toBe(400);
  expect((await me.call("POST", "/v1/backup/preview", { ...which, name: "../secrets.pvbackup" })).statusCode).toBe(400);
  expect(BackupContentsSchema.parse((await me.call("POST", "/v1/backup/preview", which)).json())).toMatchObject({ chats: 2, messages: 4, workflows: 1, aliases: 1 });

  // Deleted chats come back; work done since the backup is kept.
  await me.call("DELETE", `/v1/conversations/${lost}`);
  await me.call("PATCH", `/v1/conversations/${edited}`, { title: "Edited later" });
  await me.call("POST", "/v1/conversations", { title: "New", seed });
  expect((await me.call("POST", "/v1/backup/restore", which)).json()).toEqual({ added: 1, updated: 0 });
  expect(await me.titles()).toEqual(["Edited later", "Lost", "New"]);
  expect((await me.call("GET", `/v1/conversations/${lost}`)).json().messages).toHaveLength(2);

  const newPc = await account(fresh, "me@example.com");
  expect((await newPc.call("POST", "/v1/backup/restore", which)).json()).toEqual({ added: 4, updated: 0 });
  expect(await newPc.titles()).toEqual(["Edited", "Lost"]);
  // A restored automation waits for the user to turn it on.
  expect((await newPc.call("GET", "/v1/workflows")).json().workflows).toMatchObject([{ name: "Digest", enabled: false }]);
});

it("runs daily, keeps only the newest files, and never touches others in the folder", async () => {
  const dir = mkdtempSync(join(folder, "daily-"));
  const me = await account(pc, "daily@example.com");
  await me.call("PUT", "/v1/backup", { folder: dir, passphrase, keep: 2 });
  const others = ["notes.txt", "PexVeth-00000000-20200101-000000.pvbackup"];
  for (const f of others) writeFileSync(join(dir, f), "x");
  let now = new Date("2030-01-01T00:00:00Z");
  // Only this account is due; the other one's backups are switched off.
  await pc.database.db.update(backupSettings).set({ auto: false }).where(eq(backupSettings.folder, folder));
  const service = new BackupService(pc.database.db, new Vault({}), true, () => now);
  const later = (hours: number) => (now = new Date(now.getTime() + hours * 3_600_000));
  expect(await service.runDue()).toBe(1);
  later(5);
  expect(await service.runDue()).toBe(0);
  for (let i = 0; i < 3; i++) {
    later(25);
    expect(await service.runDue()).toBe(1);
  }
  expect(readdirSync(dir)).toHaveLength(2 + others.length);
  for (const f of others) expect(readdirSync(dir)).toContain(f);
});

it("changes the password, signs out other devices, and recovers with a single-use code", async () => {
  const me = await account(fresh, "reset@example.com");
  const login = (pw: string) => fresh.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "reset@example.com", password: pw, device } });
  const other = AuthResponseSchema.parse((await login(password)).json()).tokens.accessToken;
  const otherWorks = async () => (await fresh.app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${other}` } })).statusCode;
  expect(await otherWorks()).toBe(200);

  expect((await me.call("POST", "/v1/auth/password", { currentPassword: "nope", newPassword: "another-password-2" })).statusCode).toBe(403);
  expect((await me.call("POST", "/v1/auth/password", { currentPassword: password, newPassword: "another-password-2" })).statusCode).toBe(204);
  expect(await otherWorks()).toBe(401);
  expect((await me.call("GET", "/v1/auth/me")).statusCode).toBe(200);
  expect((await login(password)).statusCode).toBe(401);

  expect((await me.call("GET", "/v1/auth/recovery")).json()).toEqual({ remaining: 0, createdAt: null });
  expect((await me.call("POST", "/v1/auth/recovery", { password: "wrong" })).statusCode).toBe(403);
  const { codes } = RecoveryCodesResponseSchema.parse((await me.call("POST", "/v1/auth/recovery", { password: "another-password-2" })).json());
  expect(new Set(codes).size).toBe(10);
  expect(codes[0]).toMatch(/^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/);

  const recover = (code: string, newPassword = "a-third-password-3") => fresh.app.inject({ method: "POST", url: "/v1/auth/recover", payload: { email: "reset@example.com", code, newPassword, device } });
  const done = await recover(codes[0]!.toLowerCase().replaceAll("-", " "));
  expect(done.statusCode).toBe(200);
  expect((await me.call("GET", "/v1/auth/me")).statusCode).toBe(401); // every older session ended
  expect((await login("a-third-password-3")).statusCode).toBe(200);
  expect((await recover(codes[0]!)).statusCode).toBe(401); // used once
  await recover("AAAA");
  await recover("BBBB");
  expect((await recover(codes[1]!)).statusCode).toBe(429); // guessing is limited
});
