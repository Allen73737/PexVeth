import { execFile } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LocalModel, LocalModelsState, ModelBenchmark, PullProgress, SuggestedModel } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";

const run = promisify(execFile);
const GB = 1024 ** 3;

/**
 * Models worth trying, with their default download size from the Ollama library (approximate, Q4 builds).
 * The real size comes from Ollama once a model is downloaded; these only guide the choice.
 */
export const SUGGESTED_MODELS: Omit<SuggestedModel, "fit" | "installed">[] = [
  { name: "llama3.2:3b", label: "Llama 3.2 3B", about: "Small, quick all-rounder for chat on modest PCs", downloadBytes: Math.round(2.0 * GB), kinds: ["chat"] },
  { name: "qwen3:4b", label: "Qwen 3 4B", about: "Small model that can think step by step", downloadBytes: Math.round(2.6 * GB), kinds: ["chat", "reasoning"] },
  { name: "gemma3:4b", label: "Gemma 3 4B", about: "Reads images as well as text", downloadBytes: Math.round(3.3 * GB), kinds: ["chat", "vision"] },
  { name: "qwen2.5-coder:7b", label: "Qwen 2.5 Coder 7B", about: "Writes and explains code", downloadBytes: Math.round(4.7 * GB), kinds: ["code"] },
  { name: "llama3.1:8b", label: "Llama 3.1 8B", about: "Strong general model with tool use", downloadBytes: Math.round(4.9 * GB), kinds: ["chat", "tools"] },
  { name: "qwen3:8b", label: "Qwen 3 8B", about: "Thinks step by step, uses tools", downloadBytes: Math.round(5.2 * GB), kinds: ["chat", "reasoning", "tools"] },
  { name: "deepseek-r1:8b", label: "DeepSeek R1 8B", about: "Reasoning model that shows its thinking", downloadBytes: Math.round(5.2 * GB), kinds: ["reasoning"] },
  { name: "gemma3:12b", label: "Gemma 3 12B", about: "Better answers and image reading; needs a capable PC", downloadBytes: Math.round(8.1 * GB), kinds: ["chat", "vision"] },
  { name: "nomic-embed-text", label: "Nomic Embed Text", about: "For search by meaning in projects, not for chat", downloadBytes: Math.round(0.27 * GB), kinds: ["embedding"] },
];

/** Ollama model names: letters, digits and . _ - / with an optional :tag. Nothing that could be a path or option. */
const MODEL_NAME = /^[a-z0-9][a-z0-9._\-/]{0,120}(:[a-z0-9][a-z0-9._-]{0,60})?$/i;
export function checkModelName(name: string): string {
  const n = name.trim();
  if (!MODEL_NAME.test(n) || n.includes("..")) throw new AppError("validation_failed", "That isn't a valid model name, such as llama3.2:3b.");
  return n;
}

export interface Hardware {
  totalRamBytes: number;
  freeRamBytes: number;
  cpuThreads: number;
  /** Dedicated graphics memory of the largest card, or null when none was found (shared-memory graphics). */
  gpuName: string | null;
  vramBytes: number | null;
}

/** Picks the card with the most dedicated memory from `reg query` output. QWORD is hex; BINARY is little-endian bytes. */
export function parseGpu(memory: string, names: string): Pick<Hardware, "gpuName" | "vramBytes"> {
  let best: { name: string | null; bytes: number } | null = null;
  const blocks = (out: string) => out.split(/\r?\n(?=HKEY_)/).map((b) => b.trim());
  for (const block of blocks(memory)) {
    const sub = block.match(/^(HKEY_\S+)/)?.[1];
    const value = block.match(/qwMemorySize\s+REG_(?:QWORD|BINARY)\s+([0-9A-Fa-fx]+)/)?.[1];
    if (!sub || !value) continue;
    const hex = value.startsWith("0x") ? value : `0x${(value.match(/../g) ?? []).reverse().join("")}`;
    const bytes = Number(BigInt(hex));
    const name = blocks(names).find((b) => b.startsWith(`${sub}\n`) || b.startsWith(`${sub}\r`) || b === sub)?.match(/DriverDesc\s+REG_SZ\s+(.+)/)?.[1]?.trim() ?? null;
    if (!best || bytes > best.bytes) best = { name, bytes };
  }
  return best && best.bytes > 0 ? { gpuName: best.name, vramBytes: best.bytes } : { gpuName: null, vramBytes: null };
}

/** Reads dedicated graphics memory from the display adapter keys (64-bit value, unlike WMI's 4 GB-capped one). */
export async function readGpu(): Promise<Pick<Hardware, "gpuName" | "vramBytes">> {
  if (process.platform !== "win32") return { gpuName: null, vramBytes: null };
  // Full path, so a different "reg" earlier on PATH is never run.
  const reg = join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "reg.exe");
  const key = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}";
  try {
    const { stdout } = await run(reg, ["query", key, "/s", "/v", "HardwareInformation.qwMemorySize"], { timeout: 5_000, windowsHide: true });
    const names = await run(reg, ["query", key, "/s", "/v", "DriverDesc"], { timeout: 5_000, windowsHide: true }).then((r) => r.stdout, () => "");
    return parseGpu(stdout, names);
  } catch {
    // No match makes reg exit 1: shared-memory graphics only.
    return { gpuName: null, vramBytes: null };
  }
}

/**
 * Where a model of this size would run. Ollama needs roughly the file size plus working memory for the
 * conversation; it uses the graphics card when the whole model fits there, otherwise the processor.
 */
export function fitFor(downloadBytes: number, hw: Hardware): SuggestedModel["fit"] {
  const need = downloadBytes * 1.2 + 0.5 * GB;
  if (hw.vramBytes && need <= hw.vramBytes) return "gpu";
  // Leave room for Windows and PexVeth itself.
  if (need <= hw.totalRamBytes - 2.5 * GB) return "cpu";
  return "too_big";
}

interface OllamaTag {
  name: string;
  size: number;
  modified_at: string;
  details?: { family?: string; parameter_size?: string; quantization_level?: string };
}

interface Pull {
  progress: PullProgress;
  abort: AbortController;
}

/** Talks to Ollama's own API on this PC: what is installed, downloads, removal and speed tests (D-031). */
export class LocalModelService {
  private readonly pulls = new Map<string, Pull>();
  private readonly base: string;

  constructor(
    ollamaOpenAiUrl: string,
    /** Desktop only: downloads and removals change this PC. */
    readonly available: boolean,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly hardware: () => Promise<Hardware> = async () => ({ totalRamBytes: totalmem(), freeRamBytes: freemem(), cpuThreads: cpus().length, ...(await readGpu()) }),
    /** Called after a model is added or removed so model lists refresh. */
    private readonly changed: () => void = () => {},
  ) {
    this.base = ollamaOpenAiUrl.replace(/\/v1\/?$/, "");
  }

  async state(): Promise<LocalModelsState> {
    const hw = await this.hardware();
    let version: string | null;
    let installed: LocalModel[] = [];
    try {
      version = ((await this.call("/api/version", { signal: AbortSignal.timeout(3_000) })) as { version?: string }).version ?? "unknown";
      const [tags, ps] = await Promise.all([
        this.call("/api/tags") as Promise<{ models?: OllamaTag[] }>,
        (this.call("/api/ps") as Promise<{ models?: { name: string; size_vram?: number }[] }>).catch(() => ({ models: [] })),
      ]);
      const loaded = new Map((ps.models ?? []).map((m) => [m.name, m.size_vram ?? 0]));
      installed = (tags.models ?? []).map((m) => ({
        name: m.name,
        sizeBytes: m.size,
        modifiedAt: new Date(m.modified_at).toISOString(),
        family: m.details?.family ?? null,
        parameters: m.details?.parameter_size ?? null,
        quantization: m.details?.quantization_level ?? null,
        loaded: loaded.has(m.name),
        onGpu: (loaded.get(m.name) ?? 0) > 0,
        fit: fitFor(m.size, hw),
      }));
    } catch {
      version = null;
    }
    const names = new Set(installed.map((m) => m.name));
    const has = (n: string) => names.has(n) || names.has(`${n}:latest`);
    return {
      available: this.available,
      running: version !== null,
      version,
      hardware: { totalRamBytes: hw.totalRamBytes, freeRamBytes: hw.freeRamBytes, cpuThreads: hw.cpuThreads, gpuName: hw.gpuName, vramBytes: hw.vramBytes },
      installed,
      suggested: SUGGESTED_MODELS.map((s) => ({ ...s, installed: has(s.name), fit: fitFor(s.downloadBytes, hw) })),
      pulls: [...this.pulls.values()].map((p) => {
        // A finished download is reported once, then forgotten; the model now shows as installed.
        if (p.progress.status === "done") this.pulls.delete(p.progress.name);
        return p.progress;
      }),
    };
  }

  /** Starts a download in the background; progress shows in state(). */
  async pull(rawName: string): Promise<void> {
    this.requireAvailable();
    const name = checkModelName(rawName);
    const current = this.pulls.get(name);
    if (current && current.progress.status !== "error" && current.progress.status !== "done") return;
    const abort = new AbortController();
    const pull: Pull = { abort, progress: { name, status: "starting", completedBytes: 0, totalBytes: null, error: null } };
    this.pulls.set(name, pull);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}/api/pull`, { method: "POST", body: JSON.stringify({ model: name, stream: true }), headers: { "content-type": "application/json" }, signal: abort.signal });
    } catch {
      this.pulls.delete(name);
      throw new AppError("unavailable", "Ollama isn't running on this PC.");
    }
    if (!res.ok || !res.body) {
      this.pulls.delete(name);
      throw new AppError("upstream_error", `Ollama refused the download (${res.status}).`);
    }
    void this.follow(pull, res.body);
  }

  cancel(rawName: string): void {
    const name = checkModelName(rawName);
    const p = this.pulls.get(name);
    if (!p) return;
    p.abort.abort();
    this.pulls.delete(name);
  }

  async remove(rawName: string): Promise<void> {
    this.requireAvailable();
    const name = checkModelName(rawName);
    const res = await this.fetchImpl(`${this.base}/api/delete`, { method: "DELETE", body: JSON.stringify({ model: name }), headers: { "content-type": "application/json" } }).catch(() => null);
    if (!res) throw new AppError("unavailable", "Ollama isn't running on this PC.");
    if (res.status === 404) throw new AppError("not_found", "That model isn't installed.");
    if (!res.ok) throw new AppError("upstream_error", `Ollama couldn't remove it (${res.status}).`);
    this.changed();
  }

  /** Measures real speed on this PC with a short fixed prompt. Numbers come from Ollama's own timings. */
  async benchmark(rawName: string): Promise<ModelBenchmark> {
    this.requireAvailable();
    const name = checkModelName(rawName);
    const body = (await this.call("/api/generate", {
      method: "POST",
      body: JSON.stringify({ model: name, prompt: "Explain in three sentences why the sky is blue.", stream: false, options: { num_predict: 96, temperature: 0 } }),
      signal: AbortSignal.timeout(300_000),
    })) as { eval_count?: number; eval_duration?: number; prompt_eval_count?: number; prompt_eval_duration?: number; load_duration?: number; total_duration?: number };
    if (!body.eval_count || !body.eval_duration) throw new AppError("upstream_error", "Ollama didn't report timings for that run.");
    const ps = (await this.call("/api/ps").catch(() => ({ models: [] }))) as { models?: { name: string; size_vram?: number }[] };
    return {
      name,
      tokensPerSecond: round(body.eval_count / (body.eval_duration / 1e9)),
      promptTokensPerSecond: body.prompt_eval_count && body.prompt_eval_duration ? round(body.prompt_eval_count / (body.prompt_eval_duration / 1e9)) : null,
      loadSeconds: body.load_duration ? round(body.load_duration / 1e9) : null,
      totalSeconds: body.total_duration ? round(body.total_duration / 1e9) : null,
      onGpu: (ps.models ?? []).some((m) => m.name === name && (m.size_vram ?? 0) > 0),
    };
  }

  private async follow(pull: Pull, body: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let buffer = "";
    const totals = new Map<string, { total: number; completed: number }>();
    try {
      for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          const msg = JSON.parse(line) as { status?: string; digest?: string; total?: number; completed?: number; error?: string };
          if (msg.error) throw new Error(msg.error);
          // Each layer reports its own total; the download is the sum of them.
          if (msg.digest && msg.total) totals.set(msg.digest, { total: msg.total, completed: msg.completed ?? 0 });
          const all = [...totals.values()];
          pull.progress = {
            ...pull.progress,
            status: msg.status === "success" ? "done" : msg.digest ? "downloading" : "preparing",
            totalBytes: all.length ? all.reduce((t, x) => t + x.total, 0) : null,
            completedBytes: all.reduce((t, x) => t + x.completed, 0),
          };
        }
      }
      if (pull.progress.status !== "done") throw new Error("The download stopped before it finished.");
      this.changed();
    } catch (err) {
      if (pull.abort.signal.aborted) return;
      pull.progress = { ...pull.progress, status: "error", error: err instanceof Error ? err.message : "Download failed" };
    }
  }

  private async call(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await this.fetchImpl(`${this.base}${path}`, { ...init, headers: { "content-type": "application/json", ...init.headers } }).catch(() => null);
    if (!res) throw new AppError("unavailable", "Ollama isn't running on this PC.");
    if (res.status === 404) throw new AppError("not_found", "That model isn't installed.");
    if (!res.ok) throw new AppError("upstream_error", `Ollama answered ${res.status}.`);
    return res.json();
  }

  private requireAvailable() {
    if (!this.available) throw new AppError("forbidden", "Managing local models works in the PexVeth desktop app.");
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
