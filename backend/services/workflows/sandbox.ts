import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { StepError } from "./step-error";

const TIMEOUT_MS = 2_000;
/** What the thread gets beyond the limit to stop by itself, which gives a better message. */
const GRACE_MS = 500;
const START_MS = 20_000;
const IDLE_MS = 30_000;

interface Reply {
  json?: string;
  logs: string;
  error?: { name?: string; message?: string; stack?: string } | string;
  late?: boolean;
  crashed?: boolean;
}

/** From the sources it is beside this file; in both builds it is beside the server bundle. */
const file = () => ["./sandbox-worker.mjs", "./sandbox-worker.js"].map((f) => new URL(f, import.meta.url)).find((u) => existsSync(u))!;

let thread: Worker | null = null;
let idle: NodeJS.Timeout | undefined;
let queue: Promise<unknown> = Promise.resolve();

/** The next message from the thread, or null after `ms`. */
function next<T>(worker: Worker, ms: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const done = (act: () => void) => {
      clearTimeout(timer);
      worker.off("message", onMessage).off("error", onError).off("exit", onExit);
      act();
    };
    const onMessage = (m: T) => done(() => resolve(m));
    const onError = (err: Error) => done(() => reject(err));
    const onExit = () => done(() => reject(new Error("the sandbox closed")));
    const timer = setTimeout(() => done(() => resolve(null)), ms);
    worker.on("message", onMessage).on("error", onError).on("exit", onExit);
  });
}

async function drop(): Promise<void> {
  const old = thread;
  thread = null;
  await old?.terminate();
}

async function ready(): Promise<Worker> {
  if (thread) return thread;
  // None of the engine's environment goes along: it holds keys.
  const worker = new Worker(file(), { env: {}, stdin: false });
  thread = worker;
  // It must never keep the engine from closing. Also catches a failure between runs.
  worker.unref();
  worker.on("error", () => thread === worker && (thread = null));
  worker.on("exit", () => thread === worker && (thread = null));
  if ((await next(worker, START_MS)) !== "ready") {
    await drop();
    throw new Error("the sandbox did not start");
  }
  return worker;
}

/**
 * Runs a workflow's JavaScript in QuickJS, a separate engine inside WebAssembly, on a thread of its own
 * (D-044). It gets the earlier steps' results as `data` and gives back what it returns. It has no files,
 * network, timers or modules: the only thing passed in or out is JSON text. The engine keeps
 * answering while code runs, and can end the thread whatever the code does.
 */
export function runCode(code: string, data: unknown, timeoutMs = TIMEOUT_MS): Promise<{ result: unknown; logs: string }> {
  const job = queue.then(async () => {
    clearTimeout(idle);
    let reply: Reply | null;
    try {
      const worker = await ready();
      worker.postMessage({ code, data: JSON.stringify(data ?? {}), timeoutMs });
      reply = await next<Reply>(worker, timeoutMs + GRACE_MS);
    } catch {
      await drop();
      throw new StepError("The code used too much memory or stopped unexpectedly.");
    }
    const late = `The code ran for more than ${timeoutMs / 1000} seconds. Check for a loop or a pattern that never ends.`;
    if (!reply || reply.crashed) {
      await drop();
      throw new StepError(reply ? "The code used too much memory or stopped unexpectedly." : late);
    }
    idle = setTimeout(() => void drop(), IDLE_MS);
    idle.unref();
    if (reply.error !== undefined) throw new StepError(reply.late ? late : describe(reply.error));
    return { result: reply.json === undefined ? null : (JSON.parse(reply.json) as unknown), logs: reply.logs };
  });
  queue = job.catch(() => undefined);
  return job;
}

function describe(error: NonNullable<Reply["error"]>): string {
  if (typeof error === "string") return `The code failed: ${error.slice(0, 500)}`;
  const line = /step\.js:(\d+)/.exec(error?.stack ?? "")?.[1];
  const where = line && Number(line) > 1 ? ` (line ${Number(line) - 1})` : "";
  return `The code failed${where}: ${(error?.message ?? error?.name ?? "unknown error").slice(0, 500)}`;
}
