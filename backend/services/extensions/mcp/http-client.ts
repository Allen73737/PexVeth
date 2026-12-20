import { MCP_PROTOCOL_VERSION, McpClient, McpError, type McpClientOptions } from "./client";
import { readSseData } from "../../../providers/sse";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** A problem with the address, or null. Plain http is allowed only for a server on this PC. */
export function validateUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter the server's full address, for example https://example.com/mcp";
  }
  if (url.username || url.password) return "Put keys in a header, not in the address.";
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return "Online servers need an https:// address.";
  return null;
}

/** The same client over the network (MCP "Streamable HTTP"): one POST per message, answered with JSON or a stream. */
export class McpHttpClient extends McpClient {
  private session: string | null = null;
  private started = false;
  private readonly stopped = new AbortController();
  private id = 1;
  private readonly http: McpClientOptions;

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
    options: McpClientOptions = {},
  ) {
    super("", [], options);
    this.http = options;
  }

  override get running(): boolean {
    return this.started && !this.stopped.signal.aborted;
  }

  override async start(): Promise<void> {
    const invalid = validateUrl(this.url);
    if (invalid) throw new McpError(invalid, "spawn");
    this.started = true;
    await this.handshake(this.http.startTimeoutMs ?? 30_000);
  }

  override close(): void {
    if (this.stopped.signal.aborted) return;
    this.stopped.abort();
    if (this.session) {
      // Lets the server free the session. It is only a courtesy, so failures don't matter.
      void this.fetch("DELETE", undefined, AbortSignal.timeout(3_000)).catch(() => {});
    }
  }

  protected override async notify(method: string, params?: unknown): Promise<void> {
    const res = await this.fetch("POST", { jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }, AbortSignal.timeout(15_000));
    await res.body?.cancel();
  }

  protected override async request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (!this.running) throw new McpError("The MCP server is not connected.", "closed");
    const id = this.id++;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const res = await this.fetch("POST", { jsonrpc: "2.0", id, method, params }, AbortSignal.any([timeout, this.stopped.signal]));
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 404 && this.session) {
          // The server forgot the session; the next use connects again.
          this.stopped.abort();
        }
        throw new McpError(
          res.status === 401 || res.status === 403
            ? "The server refused the connection. Check its key: most servers want a header named Authorization with the value Bearer followed by the key."
            : `The server answered with status ${res.status}.`,
        );
      }
      this.session = res.headers.get("mcp-session-id") ?? this.session;
      for await (const message of this.messages(res)) {
        // Requests the server makes of us are ignored, as over stdio: it can't use PexVeth's models or files.
        if (message.id !== id || "method" in message) continue;
        if (message.error) throw new McpError(typeof message.error.message === "string" ? message.error.message : "The MCP server returned an error.");
        return message.result;
      }
      throw new McpError(`The MCP server closed the connection without answering ${method}.`);
    } catch (err) {
      if (err instanceof McpError) throw err;
      if (this.stopped.signal.aborted) throw new McpError("The MCP server was disconnected.", "closed");
      if (timeout.aborted) throw new McpError(`The MCP server did not answer ${method} within ${Math.round(timeoutMs / 1000)}s.`, "timeout");
      throw new McpError("Could not reach the MCP server.", "spawn");
    }
  }

  private async *messages(res: Response): AsyncGenerator<{ id?: unknown; result?: unknown; error?: { message?: unknown } }> {
    const size = { left: MAX_RESPONSE_BYTES };
    const body = res.body?.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          size.left -= chunk.length;
          if (size.left < 0) out.error(new McpError("The MCP server sent more than 4 MB."));
          else out.enqueue(chunk);
        },
      }),
    );
    if (!body) return;
    const parse = (text: string) => {
      try {
        const value: unknown = JSON.parse(text);
        return (Array.isArray(value) ? value : [value]) as { id?: unknown }[];
      } catch {
        return [];
      }
    };
    if (res.headers.get("content-type")?.includes("text/event-stream")) {
      for await (const data of readSseData(body)) yield* parse(data);
    } else {
      yield* parse(await new Response(body).text());
    }
  }

  private fetch(method: "POST" | "DELETE", body: unknown, signal: AbortSignal): Promise<Response> {
    return (this.http.fetchImpl ?? fetch)(this.url, {
      method,
      // Following a redirect would hand the user's key to another site.
      redirect: "error",
      headers: {
        ...this.headers,
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_PROTOCOL_VERSION,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.session ? { "mcp-session-id": this.session } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
    });
  }
}
