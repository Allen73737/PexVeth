import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthResponseSchema, LocalModelsStateSchema, ModelBenchmarkSchema } from "@pexveth/api-contracts";
import { checkModelName, fitFor, parseGpu, type Hardware } from "../services/local-models/service";
import { createTestContext, type TestContext } from "./helpers";

const GB = 1024 ** 3;
const hardware: Hardware = { totalRamBytes: 16 * GB, freeRamBytes: 8 * GB, cpuThreads: 8, gpuName: "Test GPU", vramBytes: 8 * GB };

/** A small stand-in for Ollama's own API: installed models, a streamed download, removal and timings. */
function fakeOllama() {
  const installed = new Map([["llama3.2:3b", 2 * GB]]);
  let release: (() => void) | null = null;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      const json = (v: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
      switch (`${req.method} ${req.url}`) {
        case "GET /api/version":
          return json({ version: "0.9.0" });
        case "GET /api/tags":
          return json({ models: [...installed].map(([name, size]) => ({ name, size, modified_at: "2026-12-01T00:00:00Z", details: { family: "llama", parameter_size: "3.2B", quantization_level: "Q4_K_M" } })) });
        case "GET /api/ps":
          return json({ models: [{ name: "llama3.2:3b", size_vram: GB }] });
        case "GET /v1/models":
          return json({ data: [...installed.keys()].map((id) => ({ id, object: "model" })) });
        case "POST /api/pull": {
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.write(`${JSON.stringify({ status: "pulling manifest" })}\n`);
          res.write(`${JSON.stringify({ status: "pulling a", digest: "sha256:a", total: 1000, completed: 400 })}\n`);
          // Holds the download open until the test lets it finish, so progress can be seen.
          release = () => {
            res.write(`${JSON.stringify({ status: "pulling a", digest: "sha256:a", total: 1000, completed: 1000 })}\n`);
            installed.set(body.model, 1000);
            res.end(`${JSON.stringify({ status: "success" })}\n`);
          };
          return;
        }
        case "DELETE /api/delete":
          if (!installed.delete(body.model)) return json({ error: "not found" }, 404);
          return json({});
        case "POST /api/generate":
          return json({ response: "Because…", eval_count: 96, eval_duration: 4e9, prompt_eval_count: 20, prompt_eval_duration: 0.5e9, load_duration: 1.25e9, total_duration: 5.9e9 });
        default:
          return json({ error: "no" }, 404);
      }
    });
  });
  return { server, finish: () => release?.(), installed };
}

const ollama = fakeOllama();
let pc: TestContext;
let server: TestContext;
let headers: { authorization: string };

const register = async (c: TestContext) => {
  const res = await c.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "me@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
  return { authorization: `Bearer ${AuthResponseSchema.parse(res.json()).tokens.accessToken}` };
};

beforeAll(async () => {
  await new Promise<void>((r) => ollama.server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(ollama.server.address() as AddressInfo).port}/v1`;
  pc = await createTestContext({ MCP_ENABLED: "true", LOCAL_PROVIDERS: "true", OLLAMA_BASE_URL: url, LMSTUDIO_BASE_URL: "http://127.0.0.1:9/v1" }, undefined, { localModelHardware: async () => hardware });
  server = await createTestContext({ LOCAL_PROVIDERS: "true", OLLAMA_BASE_URL: url });
  headers = await register(pc);
});
afterAll(async () => {
  await Promise.all([pc.close(), server.close()]);
  await new Promise((r) => ollama.server.close(r));
});

const state = async () => LocalModelsStateSchema.parse((await pc.app.inject({ method: "GET", url: "/v1/local-models", headers })).json());
const post = (url: string, name: string) => pc.app.inject({ method: "POST", url, headers, payload: { name } });

describe("local models", () => {
  it("judges where a model fits", () => {
    expect(fitFor(4.7 * GB, hardware)).toBe("gpu");
    expect(fitFor(8.1 * GB, hardware)).toBe("cpu");
    expect(fitFor(40 * GB, hardware)).toBe("too_big");
    expect(fitFor(2 * GB, { ...hardware, vramBytes: null })).toBe("cpu");
    expect(() => checkModelName("../etc")).toThrow();
    expect(() => checkModelName("--insecure")).toThrow();
    expect(checkModelName(" qwen3:8b ")).toBe("qwen3:8b");
  });

  it("reads graphics memory from registry output", () => {
    const k = "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
    const memory = [`${k}\\0000`, "    HardwareInformation.qwMemorySize    REG_QWORD    0x200000000", "", `${k}\\0001`, "    HardwareInformation.qwMemorySize    REG_BINARY    0000004000000000", "", "End of search: 2 match(es) found."].join("\r\n");
    const names = [`${k}\\0000`, "    DriverDesc    REG_SZ    NVIDIA GeForce RTX 4060", "", `${k}\\0001`, "    DriverDesc    REG_SZ    Intel(R) UHD Graphics", ""].join("\r\n");
    expect(parseGpu(memory, names)).toEqual({ gpuName: "NVIDIA GeForce RTX 4060", vramBytes: 8 * GB });
    expect(parseGpu("End of search: 0 match(es) found.", names)).toEqual({ gpuName: null, vramBytes: null });
  });

  it("lists, downloads with progress, tests speed and removes", async () => {
    const s = await state();
    expect(s).toMatchObject({ available: true, running: true, version: "0.9.0" });
    expect(s.installed).toEqual([expect.objectContaining({ name: "llama3.2:3b", parameters: "3.2B", loaded: true, onGpu: true, fit: "gpu" })]);
    expect(s.suggested.find((m) => m.name === "llama3.2:3b")?.installed).toBe(true);
    expect(s.suggested.find((m) => m.name === "gemma3:12b")?.fit).toBe("cpu");

    expect((await post("/v1/local-models/pull", "qwen3:4b")).statusCode).toBe(202);
    await expect.poll(async () => (await state()).pulls[0]).toMatchObject({ name: "qwen3:4b", status: "downloading", completedBytes: 400, totalBytes: 1000 });
    ollama.finish();
    await expect.poll(async () => (await state()).installed.map((m) => m.name)).toContain("qwen3:4b");

    const bench = ModelBenchmarkSchema.parse((await post("/v1/local-models/benchmark", "llama3.2:3b")).json());
    expect(bench).toEqual({ name: "llama3.2:3b", tokensPerSecond: 24, promptTokensPerSecond: 40, loadSeconds: 1.3, totalSeconds: 5.9, onGpu: true });

    expect((await post("/v1/local-models/remove", "qwen3:4b")).statusCode).toBe(200);
    expect(ollama.installed.has("qwen3:4b")).toBe(false);
    expect((await post("/v1/local-models/remove", "qwen3:4b")).statusCode).toBe(404);
    expect((await post("/v1/local-models/pull", "bad name; rm")).statusCode).toBe(400);
  });

  it("says when Ollama isn't running", async () => {
    const off = await createTestContext({ MCP_ENABLED: "true", LOCAL_PROVIDERS: "true", OLLAMA_BASE_URL: "http://127.0.0.1:9/v1", LMSTUDIO_BASE_URL: "http://127.0.0.1:9/v1" }, undefined, { localModelHardware: async () => hardware });
    try {
      const h = await register(off);
      const s = LocalModelsStateSchema.parse((await off.app.inject({ method: "GET", url: "/v1/local-models", headers: h })).json());
      expect(s).toMatchObject({ running: false, installed: [] });
      expect(s.suggested.length).toBeGreaterThan(5);
      expect((await off.app.inject({ method: "POST", url: "/v1/local-models/pull", headers: h, payload: { name: "qwen3:4b" } })).statusCode).toBe(503);
    } finally {
      await off.close();
    }
  });

  it("won't download or remove on a server", async () => {
    const h = await register(server);
    expect((await server.app.inject({ method: "POST", url: "/v1/local-models/pull", headers: h, payload: { name: "qwen3:4b" } })).statusCode).toBe(403);
    expect((await server.app.inject({ method: "POST", url: "/v1/local-models/remove", headers: h, payload: { name: "llama3.2:3b" } })).statusCode).toBe(403);
  });
});
