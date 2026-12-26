import { spawn, type ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export type Params = Record<string, unknown>;
interface Wire {
  id?: number;
  method?: string;
  params?: Params;
  result?: Params;
  error?: { message: string };
  sessionId?: string;
}

const CALL_TIMEOUT_MS = 20_000;

/**
 * Speaks the DevTools protocol over the browser's own pipes. A debugging port would let every program
 * on this PC take over the browser and its sign-ins; a pipe belongs to this process alone.
 */
export class Cdp {
  private nextId = 1;
  private readonly calls = new Map<number, { resolve: (v: Params) => void; reject: (e: Error) => void }>();
  private readonly input: Writable;
  private chunks: Buffer[] = [];
  onEvent: (method: string, params: Params, sessionId: string | undefined) => void = () => {};
  onClose: () => void = () => {};
  closed = false;

  constructor(readonly child: ChildProcess) {
    this.input = child.stdio[3] as Writable;
    const output = child.stdio[4] as Readable;
    this.input.on("error", () => this.end());
    output.on("error", () => this.end());
    output.on("data", (chunk: Buffer) => this.read(chunk));
    child.once("error", () => this.end());
    child.once("exit", () => this.end());
  }

  static launch(path: string, args: string[]): Cdp {
    return new Cdp(spawn(path, ["--remote-debugging-pipe", ...args], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] }));
  }

  send<T = Params>(method: string, params: Params = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error("The browser was closed."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => (this.calls.delete(id), reject(new Error("The browser didn't answer in time."))), CALL_TIMEOUT_MS);
      this.calls.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v as T)), reject: (e) => (clearTimeout(timer), reject(e)) });
      this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  private read(chunk: Buffer): void {
    let start = 0;
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
      const message = Buffer.concat([...this.chunks, chunk.subarray(start, end)]).toString("utf8");
      this.chunks = [];
      start = end + 1;
      this.take(JSON.parse(message) as Wire);
    }
    if (start < chunk.length) this.chunks.push(chunk.subarray(start));
  }

  private take(m: Wire): void {
    if (m.id === undefined) return void (m.method && this.onEvent(m.method, m.params ?? {}, m.sessionId));
    const call = this.calls.get(m.id);
    this.calls.delete(m.id);
    if (m.error) call?.reject(new Error(m.error.message));
    else call?.resolve(m.result ?? {});
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    for (const c of this.calls.values()) c.reject(new Error("The browser was closed."));
    this.calls.clear();
    this.onClose();
  }
}
