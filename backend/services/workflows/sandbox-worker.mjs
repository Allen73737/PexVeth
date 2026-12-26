/**
 * The thread that runs workflow code (see sandbox.ts). Plain JavaScript, because Node starts it as a
 * file of its own both from the sources and from the bundled engine.
 */
import { parentPort } from "node:worker_threads";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";

const MEMORY_BYTES = 64 * 1024 * 1024;
const STACK_BYTES = 512 * 1024;
const MAX_LOG_CHARS = 10_000;

const SETUP = `
const __show = (v) => typeof v === "string" ? v : v instanceof Error ? String(v) : JSON.stringify(v) ?? String(v);
globalThis.console = Object.fromEntries(["log", "info", "warn", "error"].map((k) => [k, (...a) => __log(a.map(__show).join(" "))]));
globalThis.__input = JSON.parse(__data);
delete globalThis.__data;
globalThis.__done = (v) => {
  if (v && typeof v.then === "function") throw new Error("Return a value, not a promise. There is nothing to wait for here.");
  return JSON.stringify(v);
};`;

const quick = await newQuickJSWASMModuleFromVariant(variant);

/** @returns {{ json?: string, logs: string, error?: unknown, late?: boolean }} */
function run({ code, data, timeoutMs }) {
  const runtime = quick.newRuntime();
  let logs = "";
  runtime.setMemoryLimit(MEMORY_BYTES);
  runtime.setMaxStackSize(STACK_BYTES);
  const deadline = Date.now() + timeoutMs;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();
  const log = vm.newFunction("__log", (line) => {
    if (logs.length < MAX_LOG_CHARS) logs += `${vm.getString(line).slice(0, MAX_LOG_CHARS - logs.length)}\n`;
  });
  vm.setProp(vm.global, "__log", log);
  log.dispose();
  const input = vm.newString(data);
  vm.setProp(vm.global, "__data", input);
  input.dispose();
  vm.unwrapResult(vm.evalCode(SETUP)).dispose();
  // The code starts on its own line, so its line numbers are one more than the user's.
  const ran = vm.evalCode(`__done((function (data) { "use strict";\n${code}\n})(__input))`, "step.js");
  const result = ran.error ? { error: vm.dump(ran.error), late: Date.now() > deadline } : { json: vm.dump(ran.value) };
  (ran.error ?? ran.value).dispose();
  vm.dispose();
  runtime.dispose();
  return { ...result, logs: logs.trimEnd() };
}

parentPort.on("message", (job) => {
  try {
    parentPort.postMessage(run(job));
  } catch {
    // The WebAssembly itself gave up, for example out of memory. sandbox.ts starts a new thread.
    parentPort.postMessage({ crashed: true, logs: "" });
  }
});
parentPort.postMessage("ready");
