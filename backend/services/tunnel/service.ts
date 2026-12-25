import { spawn, type ChildProcess } from "node:child_process";
import { access } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { TunnelStatus } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";
import { newKey } from "./envelope";
import { TunnelGateway, type Forward } from "./gateway";

const START_TIMEOUT_MS = 45_000;
const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

/** Where winget, the MSI and a manual copy put cloudflared, then everything on PATH. */
export async function findCloudflared(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const name = process.platform === "win32" ? "cloudflared.exe" : "cloudflared";
  const places = [
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", name),
    env["ProgramFiles(x86)"] && join(env["ProgramFiles(x86)"], "cloudflared", name),
    env.ProgramFiles && join(env.ProgramFiles, "cloudflared", name),
    ...(env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).map((d) => join(d, name)),
  ].filter((p): p is string => !!p);
  for (const p of places) {
    try {
      await access(p);
      return p;
    } catch {
      // not here
    }
  }
  return null;
}

/**
 * Phone access from anywhere through a free Cloudflare quick tunnel (D-035). Off until the user turns
 * it on; it stops when PexVeth closes, and every start has a new address and a new key.
 */
export class TunnelService {
  private child: ChildProcess | null = null;
  private gateway: TunnelGateway | null = null;
  private state: TunnelStatus["state"] = "off";
  private url: string | null = null;
  private key: string | null = null;
  private error: string | null = null;
  private webhooks = false;

  constructor(
    /** Desktop only: it exposes this PC. */
    readonly available: boolean,
    private readonly forward: Forward,
    private readonly locate: () => Promise<string | null> = () => findCloudflared(),
    /** Tests: runs a stand-in for cloudflared. */
    private readonly launch: (binary: string, args: string[]) => ChildProcess = (binary, args) => spawn(binary, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }),
  ) {}

  async status(): Promise<TunnelStatus> {
    const binary = await this.locate();
    return {
      available: this.available,
      installed: binary !== null,
      state: this.state,
      url: this.url,
      // The key travels only in the #fragment, which browsers never send to a server.
      phoneUrl: this.state === "on" && this.url && this.key ? `${this.url}/companion#k=${this.key}` : null,
      webhooks: this.webhooks,
      error: this.error,
    };
  }

  async start(webhooks: boolean): Promise<TunnelStatus> {
    if (!this.available) throw new AppError("forbidden", "Phone access works in the PexVeth desktop app.");
    if (this.state === "on" || this.state === "starting") return this.status();
    const binary = await this.locate();
    if (!binary) throw new AppError("unavailable", "cloudflared isn't installed. Install it, then try again.");
    this.state = "starting";
    this.error = null;
    this.webhooks = webhooks;
    this.key = newKey();
    this.gateway = new TunnelGateway(this.key, this.forward, webhooks);
    const port = await this.gateway.listen();
    // Quick tunnel: no Cloudflare account; the address changes every time.
    const child = this.launch(binary, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`]);
    this.child = child;
    try {
      this.url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Cloudflare didn't give an address in time. Check your internet connection.")), START_TIMEOUT_MS);
        const look = (chunk: Buffer) => {
          const m = URL_RE.exec(chunk.toString("utf8"));
          if (m) {
            clearTimeout(timer);
            resolve(m[0]);
          }
        };
        child.stdout?.on("data", look);
        child.stderr?.on("data", look);
        child.once("error", (e) => {
          clearTimeout(timer);
          reject(new Error(`cloudflared couldn't start: ${e.message}`));
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`cloudflared stopped (exit ${code ?? "?"}).`));
        });
      });
      this.state = "on";
      child.once("exit", () => {
        if (this.child === child) void this.reset("The tunnel closed. Turn it on again for a new address.");
      });
    } catch (err) {
      await this.reset(err instanceof Error ? err.message : "The tunnel didn't start.");
    }
    return this.status();
  }

  async stop(): Promise<TunnelStatus> {
    await this.reset(null);
    return this.status();
  }

  private async reset(error: string | null) {
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) child.kill();
    await this.gateway?.close();
    this.gateway = null;
    this.key = null;
    this.url = null;
    this.state = error ? "error" : "off";
    this.error = error;
  }
}
