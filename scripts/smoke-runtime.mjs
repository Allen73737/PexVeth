#!/usr/bin/env node
/**
 * Starts the packaged engine (after `pnpm build:runtime`) the way the desktop app does, on a spare
 * port with a throwaway database, and checks: health, sign-up, providers, CORS, then a clean
 * shutdown when stdin closes (how the app stops it) and that the data survives a restart.
 * It only ever stops processes it started.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const runtime = resolve(dirname(fileURLToPath(import.meta.url)), "..", "frontend", "desktop", "src-tauri", "runtime");
const port = 7499;
const base = `http://127.0.0.1:${port}`;
const data = mkdtempSync(join(tmpdir(), "pexveth-smoke-"));
const secrets = { AUTH_TOKEN_SECRET: randomBytes(32).toString("base64url"), API_KEY_PEPPER: randomBytes(32).toString("base64url") };
const account = { email: "smoke@example.com", password: "a-strong-password-9" };

function startEngine() {
  return spawn(join(runtime, process.platform === "win32" ? "node.exe" : "node"), [join(runtime, "backend", "server.mjs")], {
    env: {
      SYSTEMROOT: process.env.SYSTEMROOT,
      NODE_ENV: "production",
      DEPLOYMENT: "desktop",
      PORT: String(port),
      PGLITE_DATA_DIR: join(data, "db"),
      MIGRATIONS_DIR: join(runtime, "backend", "migrations"),
      PEXVETH_PARENT_PID: String(process.pid),
      LOCAL_PROVIDERS: "false",
      LOG_LEVEL: "warn",
      ...secrets,
    },
    // stdin stays open while running; closing it is the clean-shutdown signal, as in the app.
    stdio: ["pipe", "inherit", "inherit"],
  });
}

async function waitHealthy(child) {
  const started = Date.now();
  while (Date.now() - started < 120_000 && child.exitCode === null) {
    try {
      return { health: await (await fetch(`${base}/health`)).json(), seconds: (Date.now() - started) / 1000 };
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  return { health: null, seconds: (Date.now() - started) / 1000 };
}

/** Close stdin and wait for the engine to exit by itself. Returns its exit code, or null on timeout. */
async function stopGracefully(child, ms = 10_000) {
  if (child.exitCode !== null) return child.exitCode;
  child.stdin.end();
  return Promise.race([
    new Promise((r) => child.once("exit", (code) => r(code))),
    new Promise((r) => setTimeout(() => r(null), ms)),
  ]);
}

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(name);
};

const running = [];
try {
  const first = startEngine();
  running.push(first);
  const a = await waitHealthy(first);
  check("engine starts and reports health", a.health?.status === "ok", `${a.seconds.toFixed(1)}s, ${JSON.stringify(a.health?.database ?? a.health)}`);

  const reg = await fetch(`${base}/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...account, device: { name: "smoke", platform: "windows" } }),
  });
  check("local account can be created", reg.status === 201, `HTTP ${reg.status}`);
  const auth = { authorization: `Bearer ${(await reg.json()).tokens?.accessToken}`, "content-type": "application/json" };
  const providers = await fetch(`${base}/v1/providers`, { headers: auth });
  check("provider list is served", providers.ok, `HTTP ${providers.status}`);
  const cors = await fetch(`${base}/health`, { headers: { origin: "http://tauri.localhost" } });
  check("desktop WebView origin is allowed", cors.headers.get("access-control-allow-origin") === "http://tauri.localhost");

  // The sandbox is a file of its own with WebAssembly inside, so check it survived bundling.
  const at = { x: 0, y: 0 };
  const graph = {
    nodes: [
      { ...at, id: "t", key: "trigger", name: "Start", type: "trigger.manual", config: {} },
      { ...at, id: "c", key: "sum", name: "Sum", type: "code", config: { code: "return 40 + data.trigger.n;" } },
    ],
    edges: [{ from: "t", to: "c" }],
  };
  const flow = await (await fetch(`${base}/v1/workflows`, { method: "POST", headers: auth, body: JSON.stringify({ name: "smoke", enabled: false, graph }) })).json();
  let run = (await (await fetch(`${base}/v1/workflows/${flow.workflow?.id}/run`, { method: "POST", headers: auth, body: JSON.stringify({ input: { n: 2 } }) })).json()).run;
  for (let i = 0; i < 60 && run?.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 250));
    run = (await (await fetch(`${base}/v1/workflow-runs/${run.id}`, { headers: auth })).json()).run;
  }
  check("workflow code runs in its sandbox", run?.steps?.find((s) => s.nodeId === "c")?.output?.result === 42, run?.error ?? run?.status);

  const code = await stopGracefully(first);
  check("closing stdin shuts the engine down cleanly", code === 0, `exit code ${code ?? "timeout"}`);

  const second = startEngine();
  running.push(second);
  const b = await waitHealthy(second);
  check("engine restarts on the same database", b.health?.database?.status === "ok", `${b.seconds.toFixed(1)}s`);
  const login = await fetch(`${base}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...account, device: { name: "smoke", platform: "windows" } }),
  });
  check("data survives the restart (same account signs in)", login.status === 200, `HTTP ${login.status}`);
  check("second engine also stops cleanly", (await stopGracefully(second)) === 0);
} finally {
  for (const child of running) {
    if (child.exitCode === null) child.kill();
    await new Promise((r) => (child.exitCode === null ? child.once("exit", r) : r()));
  }
  rmSync(data, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("engine smoke test passed");
