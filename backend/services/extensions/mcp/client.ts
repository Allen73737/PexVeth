import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { homedir } from "node:os";
import type { McpPrompt, McpResource } from "@pexveth/api-contracts";

/**
 * A minimal Model Context Protocol client over stdio (newline-delimited JSON-RPC 2.0).
 * It speaks only what PexVeth needs: initialize, tools, resources and prompts. Requests the server
 * sends to us (sampling, roots, elicitation) are refused, so a server can never make PexVeth call
 * a model or read files on its behalf.
 */

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const STDERR_TAIL = 2_000;
export const MAX_TOOLS_PER_SERVER = 64;
const MAX_OFFERS = 200;

/** The only environment variables a server inherits. PexVeth's own secrets never reach it. */
const ENV_ALLOWLIST = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "LANG",
  "LC_ALL",
  "TERM",
];

export function serverEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined && ENV_ALLOWLIST.includes(k.toUpperCase())) out[k] = v;
  }
  return out;
}

export class McpError extends Error {
  constructor(
    message: string,
    readonly kind: "spawn" | "timeout" | "protocol" | "closed" | "tool" = "protocol",
  ) {
    super(message);
  }
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Characters cmd.exe would treat specially. Rejected so a launch line is never reinterpreted. */
const CMD_META = /[&|<>^%!"\r\n]/;

export function validateLaunch(command: string, args: string[]): string | null {
  if (!command.trim()) return "Enter the program to run.";
  if (command.length > 500 || args.length > 32 || args.some((a) => a.length > 1000)) return "The command or its arguments are too long.";
  if ([command, ...args].some((p) => CMD_META.test(p) || p.includes("\0"))) {
    return 'Arguments can\'t contain & | < > ^ % ! " or line breaks. Put each argument on its own line instead of quoting.';
  }
  return null;
}

/** On Windows, `npx`, `uvx` and other .cmd shims only start through cmd.exe; arguments are quoted, never interpreted. */
function launch(command: string, args: string[], env: Record<string, string>): ChildProcessWithoutNullStreams {
  const options = { cwd: homedir(), env: { ...serverEnv(), ...env }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"] };
  if (process.platform === "win32") {
    const line = [command, ...args].map((p) => (/[\s]/.test(p) || p === "" ? `"${p}"` : p)).join(" ");
    return spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...options, windowsVerbatimArguments: true });
  }
  return spawn(command, args, options);
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

export interface McpClientOptions {
  startTimeoutMs?: number;
  callTimeoutMs?: number;
  /** Tests launch the fixture through Node directly. */
  spawnImpl?: (command: string, args: string[], env: Record<string, string>) => ChildProcessWithoutNullStreams;
  /** Tests replace the network for online servers. */
  fetchImpl?: typeof fetch;
}

export class McpClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buffer = "";
  private stderr = "";
  private closed = false;
  serverName = "";
  /** What the server says it has. Asking for anything else is an error. */
  private has: Record<string, unknown> = {};

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly options: McpClientOptions = {},
    /** Environment variables the user set for this server, such as its API key. */
    private readonly env: Record<string, string> = {},
  ) {}

  get running(): boolean {
    return this.child !== null && !this.closed;
  }

  async start(): Promise<void> {
    const invalid = validateLaunch(this.command, this.args);
    if (invalid) throw new McpError(invalid, "spawn");
    const child = (this.options.spawnImpl ?? launch)(this.command, this.args, this.env);
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onData(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => (this.stderr = (this.stderr + chunk).slice(-STDERR_TAIL)));
    const spawnFailed = new Promise<never>((_, reject) => child.once("error", (e) => reject(new McpError(`Could not start "${this.command}": ${e.message}`, "spawn"))));
    child.once("exit", (code) => this.onExit(code));
    await Promise.race([this.handshake(this.options.startTimeoutMs ?? 60_000), spawnFailed]);
  }

  protected async handshake(timeoutMs: number): Promise<void> {
    const params = { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "PexVeth", version: "0.1.0" } };
    const result = (await this.request("initialize", params, timeoutMs)) as { serverInfo?: { name?: string }; capabilities?: Record<string, unknown> } | undefined;
    this.serverName = typeof result?.serverInfo?.name === "string" ? result.serverInfo.name : "";
    this.has = result?.capabilities ?? {};
    await this.notify("notifications/initialized");
  }

  async listTools(): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    do {
      const page = (await this.request("tools/list", cursor ? { cursor } : {})) as { tools?: unknown[]; nextCursor?: unknown };
      for (const t of page?.tools ?? []) {
        const tool = t as { name?: unknown; description?: unknown; inputSchema?: unknown };
        if (typeof tool.name !== "string" || !tool.name) continue;
        const schema = tool.inputSchema && typeof tool.inputSchema === "object" ? (tool.inputSchema as Record<string, unknown>) : { type: "object", properties: {} };
        tools.push({ name: tool.name, description: typeof tool.description === "string" ? tool.description : "", inputSchema: schema });
      }
      cursor = typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined;
    } while (cursor && tools.length < MAX_TOOLS_PER_SERVER);
    return tools.slice(0, MAX_TOOLS_PER_SERVER);
  }

  private async page(kind: "resources" | "prompts"): Promise<Record<string, unknown>[]> {
    if (!this.has[kind]) return [];
    const out: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    do {
      const page = (await this.request(`${kind}/list`, cursor ? { cursor } : {})) as Record<string, unknown> | undefined;
      const items = page?.[kind];
      if (!Array.isArray(items) || !items.length) break;
      out.push(...items.filter((i): i is Record<string, unknown> => !!i && typeof i === "object"));
      cursor = typeof page?.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined;
    } while (cursor && out.length < MAX_OFFERS);
    return out.slice(0, MAX_OFFERS);
  }

  async listResources(): Promise<McpResource[]> {
    return (await this.page("resources")).filter((r) => str(r.uri)).map((r) => ({ uri: str(r.uri), name: str(r.title) || str(r.name) || str(r.uri), description: str(r.description) }));
  }

  /** The resource's text. Pictures and other binary content are refused rather than passed on as noise. */
  async readResource(uri: string): Promise<string> {
    const result = (await this.request("resources/read", { uri })) as { contents?: { text?: unknown }[] } | undefined;
    const text = (result?.contents ?? []).flatMap((c) => (typeof c?.text === "string" ? [c.text] : []));
    if (!text.length) throw new McpError("This isn't text, so it can't be added to a message.", "tool");
    return text.join("\n\n");
  }

  async listPrompts(): Promise<McpPrompt[]> {
    return (await this.page("prompts"))
      .filter((p) => str(p.name))
      .map((p) => ({
        name: str(p.name),
        title: str(p.title) || str(p.name),
        description: str(p.description),
        arguments: (Array.isArray(p.arguments) ? (p.arguments as Record<string, unknown>[]) : [])
          .filter((a) => str(a?.name))
          .slice(0, 20)
          .map((a) => ({ name: str(a.name), description: str(a.description), required: a.required === true })),
      }));
  }

  /** The prompt as one message, for the user to read and change before sending. */
  async getPrompt(name: string, args: Record<string, string>): Promise<string> {
    type Content = { text?: unknown; resource?: { text?: unknown } };
    const result = (await this.request("prompts/get", { name, arguments: args })) as { messages?: { role?: unknown; content?: Content | Content[] }[] } | undefined;
    const messages = result?.messages ?? [];
    const several = messages.some((m) => m.role === "assistant");
    const text = messages.flatMap((m) => {
      const said = [m.content ?? []].flat().map((c) => str(c.text) || str(c.resource?.text)).filter(Boolean).join("\n\n");
      return said ? [several ? `${m.role === "assistant" ? "Assistant" : "User"}: ${said}` : said] : [];
    });
    if (!text.length) throw new McpError("This prompt has no text.", "tool");
    return text.join("\n\n");
  }

  /** Returns the tool's text output. A tool-reported error throws McpError("tool") with its text. */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const result = (await this.request("tools/call", { name, arguments: args }, this.options.callTimeoutMs ?? 120_000)) as {
      content?: { type?: string; text?: string; mimeType?: string }[];
      structuredContent?: unknown;
      isError?: boolean;
    };
    const parts = (result?.content ?? []).map((c) =>
      c.type === "text" && typeof c.text === "string" ? c.text : `[${c.type ?? "content"}${c.mimeType ? ` ${c.mimeType}` : ""} omitted]`,
    );
    let text = parts.join("\n").trim();
    if (!text && result?.structuredContent !== undefined) text = JSON.stringify(result.structuredContent);
    if (result?.isError) throw new McpError(text || "The tool reported an error.", "tool");
    return text || "(The tool returned no text.)";
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new McpError("The MCP server was stopped.", "closed"));
    const child = this.child;
    if (!child) return;
    child.stdin.end();
    // Give it a moment to exit on its own, then make sure it does.
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === "win32" && child.pid) {
          spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
        } else child.kill();
      }
    }, 1_500).unref();
  }

  protected request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (!this.child || this.closed) return Promise.reject(new McpError("The MCP server is not running.", "closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new McpError(`The MCP server did not answer ${method} within ${Math.round(timeoutMs / 1000)}s.`, "timeout"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  protected notify(method: string, params?: unknown): void | Promise<void> {
    this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  private write(message: unknown): void {
    if (this.child?.stdin.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE_BYTES && !this.buffer.includes("\n")) {
      this.failAll(new McpError("The MCP server sent a message larger than 4 MB.", "protocol"));
      this.close();
      return;
    }
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string): void {
    let msg: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: unknown } };
    try {
      msg = JSON.parse(line);
    } catch {
      return; // Servers sometimes print logs to stdout; ignore lines that aren't JSON-RPC.
    }
    if (typeof msg.method === "string") {
      // A request from the server. Answer pings; refuse everything else.
      if (msg.id !== undefined) {
        if (msg.method === "ping") this.write({ jsonrpc: "2.0", id: msg.id, result: {} });
        else this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "PexVeth does not support this request" } });
      }
      return;
    }
    if (typeof msg.id !== "number") return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.error) pending.reject(new McpError(typeof msg.error.message === "string" ? msg.error.message : "The MCP server returned an error.", "protocol"));
    else pending.resolve(msg.result);
  }

  private onExit(code: number | null): void {
    const detail = this.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400);
    this.failAll(new McpError(`The MCP server exited${code === null ? "" : ` with code ${code}`}${detail ? `: ${detail}` : "."}`, "closed"));
    this.closed = true;
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}
