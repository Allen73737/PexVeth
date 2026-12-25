import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { open, seal } from "./envelope";

/** What the gateway asks the engine for, and gets back. */
export interface Forwarded {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
}
export interface Reply {
  status: number;
  type: string;
  body: string;
}
export type Forward = (req: Forwarded) => Promise<Reply>;

interface Envelope {
  method: string;
  path: string;
  auth?: string;
  body?: string;
  /** Milliseconds; requests older than two minutes are refused, and each nonce works once. */
  ts: number;
  nonce: string;
}

const MAX_BODY = 1024 * 1024;
const MAX_HOOK_BODY = 256 * 1024;
const WINDOW_MS = 2 * 60_000;
const PER_MINUTE = 240;

/**
 * Everything the phone page needs, and nothing else. In particular: no sign-in with a password, no
 * account creation, no settings, keys, files, terminals, workflows or the tunnel itself.
 */
const ALLOWED: [string, RegExp][] = [
  ["GET", /^\/v1\/device-sync\/state$/],
  ["PUT", /^\/v1\/device-sync\/heartbeat$/],
  ["POST", /^\/v1\/device-sync\/pair$/],
  ["POST", /^\/v1\/device-sync\/commands$/],
  ["PATCH", /^\/v1\/device-sync\/commands\/[\w-]+$/],
  ["POST", /^\/v1\/auth\/refresh$/],
  ["POST", /^\/v1\/auth\/logout$/],
  ["GET", /^\/v1\/conversations(\?[\w=&%.-]*)?$/],
  ["POST", /^\/v1\/conversations$/],
  ["GET", /^\/v1\/conversations\/[\w-]+$/],
  ["POST", /^\/v1\/conversations\/[\w-]+\/reply$/],
];
export const allowed = (method: string, path: string) => ALLOWED.some(([m, re]) => m === method && re.test(path));

/**
 * The only door the tunnel opens (D-035). It listens on 127.0.0.1 for cloudflared alone and serves:
 * the companion page; POST /x, sealed requests for the routes above; and, if the user allowed it,
 * workflow webhooks. Anything else is 404, so the engine's own port is never exposed.
 */
export class TunnelGateway {
  private server: Server | null = null;
  private readonly seen = new Map<string, number>();
  private window = { start: 0, count: 0 };

  constructor(
    private readonly key: string,
    private readonly forward: Forward,
    private readonly webhooks: boolean,
    private readonly now: () => number = Date.now,
  ) {}

  async listen(): Promise<number> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => this.send(res, 500, "text/plain", "error")));
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  private send(res: ServerResponse, status: number, type: string, body: string) {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" }).end(body);
  }

  private async body(req: IncomingMessage, max: number): Promise<string | null> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) return null;
      chunks.push(c as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const t = this.now();
    if (t - this.window.start > 60_000) this.window = { start: t, count: 0 };
    if (++this.window.count > PER_MINUTE) return this.send(res, 429, "text/plain", "Too many requests");
    const url = req.url ?? "/";
    const path = url.split("?")[0]!;

    if (req.method === "GET" && (path === "/companion" || path === "/sync")) {
      const page = await this.forward({ method: "GET", path, headers: {} });
      return this.send(res, page.status, page.type, page.body);
    }

    if (req.method === "POST" && path === "/x") {
      const raw = await this.body(req, MAX_BODY);
      if (raw === null) return this.send(res, 413, "text/plain", "Too large");
      let sealed: unknown;
      try {
        sealed = JSON.parse(raw);
      } catch {
        return this.send(res, 400, "text/plain", "Bad request");
      }
      const env = open<Envelope>(this.key, sealed);
      // Without the key from the QR code nothing gets past here, not even pairing.
      if (!env || typeof env.path !== "string" || typeof env.method !== "string") return this.send(res, 403, "text/plain", "Scan the QR code on your PC again");
      if (Math.abs(t - Number(env.ts)) > WINDOW_MS || typeof env.nonce !== "string" || this.seen.has(env.nonce)) return this.send(res, 403, "text/plain", "Expired request");
      this.remember(env.nonce, t);
      const method = env.method.toUpperCase();
      let reply: Reply;
      if (!allowed(method, env.path)) {
        reply = { status: 403, type: "application/json", body: JSON.stringify({ error: { code: "forbidden", message: env.path.startsWith("/v1/auth/login") ? "Sign in with a pairing code from your PC instead." : "Not available from the phone." } }) };
      } else {
        reply = await this.forward({
          method,
          path: env.path,
          headers: { ...(env.auth ? { authorization: env.auth } : {}), ...(env.body !== undefined ? { "content-type": "application/json" } : {}) },
          ...(env.body !== undefined ? { body: env.body } : {}),
        });
      }
      return this.send(res, 200, "application/json", JSON.stringify(seal(this.key, reply)));
    }

    if (this.webhooks && /^\/hooks\/[A-Za-z0-9_-]{20,64}$/.test(path) && (req.method === "POST" || req.method === "GET")) {
      const body = req.method === "POST" ? await this.body(req, MAX_HOOK_BODY) : undefined;
      if (body === null) return this.send(res, 413, "text/plain", "Too large");
      const ct = String(req.headers["content-type"] ?? "");
      const r = await this.forward({ method: req.method, path: url, headers: body ? { "content-type": ct.includes("json") ? "application/json" : "text/plain" } : {}, ...(body ? { body } : {}) });
      return this.send(res, r.status, r.type, r.body);
    }

    return this.send(res, 404, "text/plain", "Not found");
  }

  private remember(nonce: string, t: number) {
    this.seen.set(nonce, t);
    if (this.seen.size > 5_000) for (const [n, at] of this.seen) if (t - at > WINDOW_MS) this.seen.delete(n);
  }
}
