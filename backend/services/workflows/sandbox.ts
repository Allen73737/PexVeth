import type { QuickJSWASMModule } from "quickjs-emscripten-core";
import { StepError } from "./step-error";

const TIMEOUT_MS = 2_000;
const MEMORY_BYTES = 64 * 1024 * 1024;
const STACK_BYTES = 512 * 1024;
const MAX_LOG_CHARS = 10_000;

let engine: Promise<QuickJSWASMModule> | null = null;
/** Loaded on first use; most people's workflows have no code. */
function load(): Promise<QuickJSWASMModule> {
  engine ??= (async () => {
    const [{ newQuickJSWASMModuleFromVariant }, variant] = await Promise.all([import("quickjs-emscripten-core"), import("@jitl/quickjs-singlefile-mjs-release-sync")]);
    return newQuickJSWASMModuleFromVariant(variant.default);
  })();
  return engine;
}

/**
 * Runs a workflow's JavaScript in QuickJS, a separate engine inside WebAssembly (D-044). It gets the
 * earlier steps' results as `data` and gives back what it returns. It has no files, network, timers or
 * modules, and nothing of the engine it runs in: the only thing passed in or out is JSON text.
 */
export async function runCode(code: string, data: unknown, timeoutMs = TIMEOUT_MS): Promise<{ result: unknown; logs: string }> {
  const quick = await load();
  const runtime = quick.newRuntime();
  let logs = "";
  try {
    runtime.setMemoryLimit(MEMORY_BYTES);
    runtime.setMaxStackSize(STACK_BYTES);
    const deadline = Date.now() + timeoutMs;
    runtime.setInterruptHandler(() => Date.now() > deadline);
    const vm = runtime.newContext();
    try {
      const log = vm.newFunction("__log", (line) => {
        if (logs.length < MAX_LOG_CHARS) logs += `${vm.getString(line).slice(0, MAX_LOG_CHARS - logs.length)}\n`;
      });
      vm.setProp(vm.global, "__log", log);
      log.dispose();
      const input = vm.newString(JSON.stringify(data ?? {}));
      vm.setProp(vm.global, "__data", input);
      input.dispose();
      vm.unwrapResult(vm.evalCode(SETUP)).dispose();
      // The code starts on its own line, so its line numbers are one more than the user's.
      const ran = vm.evalCode(`__done((function (data) { "use strict";\n${code}\n})(__input))`, "step.js");
      if (ran.error) {
        const error = vm.dump(ran.error) as { name?: string; message?: string; stack?: string } | string;
        ran.error.dispose();
        throw new StepError(describe(error, Date.now() > deadline, timeoutMs));
      }
      const text = vm.dump(ran.value) as string | undefined;
      ran.value.dispose();
      return { result: text === undefined ? null : (JSON.parse(text) as unknown), logs: logs.trimEnd() };
    } finally {
      vm.dispose();
    }
  } catch (err) {
    if (!(err instanceof StepError)) {
      // The WebAssembly itself gave up, for example out of memory. Start clean next time.
      engine = null;
      throw new StepError("The code used too much memory or stopped unexpectedly.");
    }
    throw err;
  } finally {
    if (engine) runtime.dispose();
  }
}

const SETUP = `
const __show = (v) => typeof v === "string" ? v : v instanceof Error ? String(v) : JSON.stringify(v) ?? String(v);
globalThis.console = Object.fromEntries(["log", "info", "warn", "error"].map((k) => [k, (...a) => __log(a.map(__show).join(" "))]));
globalThis.__input = JSON.parse(__data);
delete globalThis.__data;
globalThis.__done = (v) => {
  if (v && typeof v.then === "function") throw new Error("Return a value, not a promise. There is nothing to wait for here.");
  return JSON.stringify(v);
};`;

function describe(error: { name?: string; message?: string; stack?: string } | string, late: boolean, timeoutMs: number): string {
  if (late) return `The code ran for more than ${timeoutMs / 1000} seconds. Check for a loop that never ends.`;
  if (typeof error === "string") return `The code failed: ${error.slice(0, 500)}`;
  const line = /step\.js:(\d+)/.exec(error.stack ?? "")?.[1];
  const where = line && Number(line) > 1 ? ` (line ${Number(line) - 1})` : "";
  return `The code failed${where}: ${(error.message ?? error.name ?? "unknown error").slice(0, 500)}`;
}
