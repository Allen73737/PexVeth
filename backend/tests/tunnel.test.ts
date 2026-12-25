import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, TunnelStatusSchema } from "@pexveth/api-contracts";
import { newKey, open, seal } from "../services/tunnel/envelope";
import { allowed } from "../services/tunnel/gateway";
import { createTestContext, type TestContext } from "./helpers";

const dir = mkdtempSync(join(tmpdir(), "pv-tunnel-"));
// Stands in for cloudflared: says an address the way cloudflared does (port in the name, for the test), then waits.
const fakeCloudflared = join(dir, "fake-cloudflared.mjs");
writeFileSync(
  fakeCloudflared,
  `const port = new URL(process.argv[process.argv.indexOf("--url") + 1]).port;
process.stderr.write("INF Requesting new quick Tunnel on trycloudflare.com...\\n");
setTimeout(() => process.stderr.write("INF |  https://p" + port + ".trycloudflare.com  |\\n"), 50);
setInterval(() => {}, 1000);`,
);

let ctx: TestContext;
let me: { authorization: string };
const launched: number[] = [];

beforeAll(async () => {
  ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, {
    tunnelLocate: async () => fakeCloudflared,
    tunnelLaunch: (binary, args) => {
      const child = spawn(process.execPath, [binary, ...args], { stdio: ["ignore", "pipe", "pipe"] });
      launched.push(child.pid!);
      return child;
    },
  });
  const res = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "me@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  me = { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
});
afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("tunnel envelope and route list", () => {
  it("opens only with the same key, and lets through only the phone page's routes", () => {
    const key = newKey();
    const s = seal(key, { hello: "phone" });
    expect(open(key, s)).toEqual({ hello: "phone" });
    expect(open(newKey(), s)).toBeNull();
    expect(open(key, { ...s, ct: s.ct.slice(0, -2) + (s.ct.endsWith("A") ? "B" : "A") })).toBeNull();
    expect(allowed("POST", "/v1/device-sync/pair")).toBe(true);
    expect(allowed("GET", "/v1/conversations/cnv_1")).toBe(true);
    for (const [m, p] of [["POST", "/v1/auth/login"], ["POST", "/v1/auth/register"], ["GET", "/v1/projects"], ["POST", "/v1/tunnel"], ["GET", "/v1/workflows"], ["GET", "/v1/conversations/../tunnel"]] as const) expect(allowed(m, p)).toBe(false);
  });
});

describe("phone access through a tunnel", () => {
  it("starts, serves the page, accepts only sealed requests on the short list, and stops", async () => {
    const start = await ctx.app.inject({ method: "POST", url: "/v1/tunnel", headers: me, payload: {} });
    expect(start.headers["cache-control"]).toBe("no-store");
    const status = TunnelStatusSchema.parse(start.json());
    expect(status).toMatchObject({ installed: true, state: "on", webhooks: false });
    const port = /p(\d+)\.trycloudflare/.exec(status.url!)![1];
    const key = /#k=([\w-]+)$/.exec(status.phoneUrl!)![1]!;
    const gw = `http://127.0.0.1:${port}`;

    const page = await fetch(`${gw}/companion`);
    expect(page.status).toBe(200);
    const html = await page.text();
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
    // The page's own code must still be valid JavaScript after the template string is evaluated.
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('replace(/\\+/g, "-")');

    const x = async (env: object, k = key) => fetch(`${gw}/x`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(seal(k, env)) });
    const sealed = async (method: string, path: string, body?: object, auth?: string) => {
      const res = await x({ method, path, ...(auth ? { auth } : {}), ...(body ? { body: JSON.stringify(body) } : {}), ts: Date.now(), nonce: randomBytes(16).toString("base64url") });
      expect(res.status).toBe(200);
      return open<{ status: number; type: string; body: string }>(key, await res.json())!;
    };

    // Pair with a code made on the PC, entirely through the sealed channel.
    const code = (await ctx.app.inject({ method: "POST", url: "/v1/device-sync/pair-code", headers: me })).json().code as string;
    const paired = await sealed("POST", "/v1/device-sync/pair", { code, device: { name: "Phone", platform: "android" } });
    expect(paired.status, paired.body).toBe(200);
    const phoneAuth = `Bearer ${JSON.parse(paired.body).tokens.accessToken as string}`;
    expect((await sealed("GET", "/v1/conversations", undefined, phoneAuth)).status).toBe(200);

    // Off the list: refused inside the envelope; password sign-in points to pairing.
    const login = await sealed("POST", "/v1/auth/login", { email: "me@example.com", password: "a-strong-password-1", device: { name: "x", platform: "web" } });
    expect(login.status).toBe(403);
    expect(JSON.parse(login.body).error.message).toContain("pairing code");
    expect((await sealed("GET", "/v1/projects", undefined, phoneAuth)).status).toBe(403);
    expect((await sealed("GET", "/v1/tunnel", undefined, phoneAuth)).status).toBe(403);

    // Wrong key, an old request, a replay, or a plain request: nothing gets through.
    const env = { method: "GET", path: "/v1/conversations", auth: phoneAuth, ts: Date.now(), nonce: "once-only-nonce-1234" };
    expect((await x(env, newKey())).status).toBe(403);
    expect((await x({ ...env, nonce: "old-one-123456789", ts: Date.now() - 10 * 60_000 })).status).toBe(403);
    expect((await x(env)).status).toBe(200);
    expect((await x(env)).status).toBe(403);
    expect((await fetch(`${gw}/v1/conversations`, { headers: { authorization: phoneAuth } })).status).toBe(404);
    expect((await fetch(`${gw}/hooks/${"a".repeat(32)}`, { method: "POST" })).status).toBe(404);

    const stopped = TunnelStatusSchema.parse((await ctx.app.inject({ method: "DELETE", url: "/v1/tunnel", headers: me })).json());
    expect(stopped).toMatchObject({ state: "off", url: null, phoneUrl: null });
    await expect(fetch(`${gw}/companion`)).rejects.toThrow();
    // The stand-in was stopped too.
    await expect.poll(() => { try { process.kill(launched[0]!, 0); return true; } catch { return false; } }).toBe(false);
  });

  it("explains when cloudflared is missing, and stays off on a server", async () => {
    const missing = await createTestContext({ MCP_ENABLED: "true" }, undefined, { tunnelLocate: async () => null });
    const server = await createTestContext();
    try {
      for (const c of [missing, server]) {
        const r = await c.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "m@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
        const h = { authorization: `Bearer ${r.json().tokens.accessToken}` };
        const res = await c.app.inject({ method: "POST", url: "/v1/tunnel", headers: h, payload: {} });
        if (c === missing) {
          expect(res.statusCode).toBe(503);
          expect(TunnelStatusSchema.parse((await c.app.inject({ method: "GET", url: "/v1/tunnel", headers: h })).json())).toMatchObject({ installed: false, state: "off" });
        } else expect(res.statusCode).toBe(403);
      }
    } finally {
      await Promise.all([missing.close(), server.close()]);
    }
  });
});
