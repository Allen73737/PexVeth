import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, ConversationListResponseSchema } from "@pexveth/api-contracts";
import { open, seal, type Snapshot } from "../services/sync/service";
import { createTestContext, type TestContext } from "./helpers";

const folder = mkdtempSync(join(tmpdir(), "pv-sync-"));
let home: TestContext;
let laptop: TestContext;
let homeAuth: { authorization: string };
let laptopAuth: { authorization: string };
const passphrase = "correct horse battery";

const register = async (c: TestContext, email: string) => {
  const res = await c.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email, password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};
beforeAll(async () => {
  // Two PCs, each with its own engine and account.
  [home, laptop] = await Promise.all([createTestContext({ MCP_ENABLED: "true" }), createTestContext({ MCP_ENABLED: "true" })]);
  homeAuth = await register(home, "me@example.com");
  laptopAuth = await register(laptop, "me@example.com");
});
afterAll(async () => {
  await Promise.all([home.close(), laptop.close()]);
  rmSync(folder, { recursive: true, force: true });
});

const on = (pc: TestContext, auth: { authorization: string }) => ({
  call: (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => pc.app.inject({ method, url, headers: auth, ...(payload ? { payload } : {}) }),
  titles: async () =>
    ConversationListResponseSchema.parse((await pc.app.inject({ method: "GET", url: "/v1/conversations", headers: auth })).json())
      .conversations.map((c) => c.title)
      .sort(),
  sync: async () => (await pc.app.inject({ method: "POST", url: "/v1/sync/run", headers: auth })).json().report,
});

describe("sync between PCs", () => {
  it("copies chats, projects and agents both ways, and spreads deletions", async () => {
    const [a, b] = [on(home, homeAuth), on(laptop, laptopAuth)];
    const seed = { user: "hello", assistant: "hi", modelRef: "groq:x" };
    const kept = (await a.call("POST", "/v1/conversations", { title: "Kept", seed })).json().conversation.id;
    await a.call("POST", "/v1/conversations", { title: "Doomed", seed });
    await a.call("POST", "/v1/projects", { name: "Garden" });
    const agent = { name: "Chef", description: "", instructions: "Cook.", icon: "chef", color: "lime", modelRef: "auto", tools: [], starters: [], routine: { prompt: "Plan dinner", everyHours: 24, nextAt: "2030-01-01T08:00:00.000Z" } };
    await a.call("POST", "/v1/agents", agent);

    expect((await a.call("PUT", "/v1/sync", { folder, passphrase: "short" })).statusCode).toBe(400);
    expect((await a.call("PUT", "/v1/sync", { folder: join(folder, "missing"), passphrase })).statusCode).toBe(400);
    expect((await a.call("PUT", "/v1/sync", { folder, passphrase })).statusCode).toBe(200);
    expect((await b.call("PUT", "/v1/sync", { folder, passphrase })).json().report).toMatchObject({ devices: 1, added: 4 });
    expect(await b.titles()).toEqual(["Doomed", "Kept"]);
    const copy = (await b.call("GET", `/v1/conversations/${kept}`)).json();
    expect(copy.messages.map((m: { content: string }) => m.content)).toEqual(["hello", "hi"]);
    expect((await b.call("GET", "/v1/projects")).json().projects.map((p: { name: string }) => p.name)).toEqual(["Garden"]);
    // Its schedule stays on the PC where it was set, or both would run it.
    expect((await b.call("GET", "/v1/agents")).json().agents[0]).toMatchObject({ name: "Chef", routine: null });

    const doomed = (await b.call("GET", "/v1/conversations")).json().conversations.find((c: { title: string }) => c.title === "Doomed").id;
    await b.call("DELETE", `/v1/conversations/${doomed}`);
    await b.call("PATCH", `/v1/conversations/${kept}`, { title: "Kept, renamed" });
    await b.call("POST", "/v1/conversations", { title: "From laptop", seed });
    await b.sync();
    expect(await a.sync()).toMatchObject({ devices: 1, deleted: 1 });
    expect(await a.titles()).toEqual(["From laptop", "Kept, renamed"]);
    expect((await a.call("GET", "/v1/agents")).json().agents[0].routine).toMatchObject({ prompt: "Plan dinner" });
    // Nothing comes back from the dead on the next round.
    await b.sync();
    expect(await b.titles()).toEqual(["From laptop", "Kept, renamed"]);
  });

  it("keeps the files unreadable without the passphrase, and never includes keys or sign-ins", async () => {
    const files = readdirSync(join(folder, "PexVeth Sync")).filter((f) => f.endsWith(".pvsync"));
    expect(files).toHaveLength(2);
    const raw = readFileSync(join(folder, "PexVeth Sync", files[0]!));
    expect(raw.toString("latin1")).not.toContain("Kept");
    expect(await open(raw, "wrong passphrase")).toBeNull();
    const snapshot = (await open(raw, passphrase))!;
    expect(Object.keys(snapshot).sort()).toEqual(["agents", "at", "conversations", "deletions", "device", "format", "projects", "skills", "userMemories"]);
    expect(JSON.stringify(snapshot)).not.toMatch(/ownerId|password|secret/i);

    const other = on(laptop, await register(laptop, "someone@example.com"));
    expect((await other.call("PUT", "/v1/sync", { folder, passphrase: "a different one" })).json().report).toMatchObject({ devices: 0, unreadable: expect.arrayContaining([expect.stringMatching(/\.pvsync$/)]) });
    expect(await other.titles()).toEqual([]);
  });

  it("round-trips a snapshot exactly", async () => {
    const snapshot: Snapshot = { format: 1, device: "d", at: "x", conversations: [], projects: [], agents: [], skills: [], deletions: [] };
    expect(await open(await seal(snapshot, passphrase), passphrase)).toEqual(snapshot);
    expect(await open(Buffer.from("PVSYNC1 nonsense that is long enough to read a header"), passphrase)).toBeNull();
  });
});
