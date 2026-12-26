import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserAction, BrowserStatus } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";
import type { ChatTool } from "../chat/tools";
import { BrowserError, BrowserSession, siteOf, toAddress } from "./session";
import { browserTools } from "./tools";

export interface BrowserOptions {
  /** Where the profile is kept. */
  dir: string;
  /** A browser to use instead of looking for one. */
  path?: string | undefined;
  /** Tests run without a window. */
  args?: string[];
  /** Tests don't wait as long for what isn't there. */
  patienceMs?: number;
}

/** Edge comes with Windows, so it is the one that is nearly always there. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env): { name: string; path: string } | null {
  const windows = [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].filter((d): d is string => !!d);
  const places: [string, string][] =
    process.platform === "win32"
      ? [
          ...windows.map((d): [string, string] => ["Microsoft Edge", join(d, "Microsoft", "Edge", "Application", "msedge.exe")]),
          ...windows.map((d): [string, string] => ["Google Chrome", join(d, "Google", "Chrome", "Application", "chrome.exe")]),
        ]
      : [
          ["Google Chrome", "/usr/bin/google-chrome"],
          ["Chromium", "/usr/bin/chromium"],
          ["Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
        ];
  const found = places.find(([, path]) => existsSync(path));
  return found ? { name: found[0], path: found[1] } : null;
}

/**
 * A browser window of the agents' own (D-049). Its profile is separate from the user's browser, so
 * agents have only the sign-ins the user makes in it, and each site needs the user's yes first.
 */
export class BrowserService {
  private readonly sessions = new Map<string, Promise<BrowserSession>>();

  constructor(
    readonly available: boolean,
    private readonly options: BrowserOptions,
  ) {}

  private browser(): { name: string; path: string } | null {
    const { path } = this.options;
    return path ? (existsSync(path) ? { name: "Your chosen browser", path } : null) : findBrowser();
  }

  private profile(ownerId: string): string {
    return join(this.options.dir, ownerId.replace(/[^A-Za-z0-9_-]/g, "_"));
  }

  /** The window, if one is open. */
  async open(ownerId: string): Promise<BrowserSession | null> {
    const s = await this.sessions.get(ownerId)?.catch(() => null);
    return s && !s.cdp.closed ? s : null;
  }

  /** The window, opened if needed. */
  async session(ownerId: string): Promise<BrowserSession> {
    if (!this.available) throw new BrowserError("The browser works in the PexVeth desktop app only.");
    const open = await this.open(ownerId);
    if (open) return open;
    const waiting = this.sessions.get(ownerId);
    if (waiting && !(await waiting.then((s) => s.cdp.closed, () => true))) return waiting;
    const browser = this.browser();
    if (!browser) throw new BrowserError("Neither Microsoft Edge nor Google Chrome was found on this PC.");
    const starting = BrowserSession.start(browser.path, [
      `--user-data-dir=${this.profile(ownerId)}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      // Nothing keeps running once the window is closed.
      "--disable-background-mode",
      "--hide-crash-restore-bubble",
      ...(this.options.args ?? []),
      "about:blank",
    ], this.options.patienceMs).catch(() => {
      throw new BrowserError(`${browser.name} didn't start. If a window PexVeth opened earlier is still there, close it and try again.`);
    });
    this.sessions.set(ownerId, starting);
    starting.catch(() => this.sessions.delete(ownerId));
    return starting;
  }

  async status(ownerId: string): Promise<BrowserStatus> {
    const s = await this.open(ownerId);
    return {
      available: this.available,
      browser: this.available ? (this.browser()?.name ?? null) : null,
      running: !!s,
      url: s?.url && siteOf(s.url) ? s.url : null,
      sites: s ? [...s.sites].sort() : [],
      recording: s?.recording ?? null,
    };
  }

  /** The user opens the window themselves, to sign in somewhere or to show what to do. */
  async show(ownerId: string, typed: string, record: boolean): Promise<BrowserStatus> {
    const address = typed ? toAddress(typed) : null;
    if ((typed || record) && !address) throw new AppError("validation_failed", "Enter a web address, such as example.com");
    try {
      const s = await this.session(ownerId);
      if (record) await s.record(address!);
      else if (address) await s.visit(address);
      await s.front();
    } catch (err) {
      throw err instanceof BrowserError ? new AppError("unavailable", err.message) : err;
    }
    return this.status(ownerId);
  }

  async pick(ownerId: string): Promise<void> {
    const s = await this.open(ownerId);
    if (!s?.recording) throw new AppError("conflict", "Nothing is being recorded.");
    await s.pick();
  }

  async stopRecording(ownerId: string): Promise<BrowserAction[]> {
    const s = await this.open(ownerId);
    if (!s) throw new AppError("conflict", "The browser window was closed, so there is nothing to keep.");
    return s.stopRecording();
  }

  async close(ownerId: string): Promise<void> {
    await (await this.open(ownerId))?.close();
    this.sessions.delete(ownerId);
  }

  /** Removes every sign-in, cookie and page this browser kept. */
  async clear(ownerId: string): Promise<void> {
    await this.close(ownerId);
    await rm(this.profile(ownerId), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id).catch(() => {})));
  }

  async tools(ownerId: string): Promise<ChatTool[]> {
    return this.available ? browserTools(this, ownerId, await this.open(ownerId)) : [];
  }

  /** Carries out what the user recorded. Their steps name the sites, so no page can lead anywhere else. */
  async replay(ownerId: string, actions: BrowserAction[], signal: AbortSignal): Promise<Record<string, string>> {
    const s = await this.session(ownerId);
    const sites = new Set(actions.flatMap((a) => (a.do === "open" ? [siteOf(a.url)] : [])).filter((x): x is string => !!x));
    const out: Record<string, string> = {};
    await s.act(sites, async () => {
      for (const [i, a] of actions.entries()) {
        signal.throwIfAborted();
        try {
          const blocked = await this.replayOne(s, a, out);
          if (blocked[0]) throw new BrowserError(blocked[0].replace(/ Use browser_open.*$/, " Add an “Open” step for it if that is right."));
        } catch (err) {
          if (!(err instanceof BrowserError)) throw err;
          const signIn = a.do === "open" ? false : await s.look().then((v) => v.signIn, () => false);
          throw new BrowserError(`Step ${i + 1}: ${err.message}${signIn ? " The page asks for a password: sign in once in the agents' browser (Integrations), then run this again." : ""}`);
        }
      }
    });
    return out;
  }

  private async replayOne(s: BrowserSession, a: BrowserAction, out: Record<string, string>): Promise<string[]> {
    if (a.do === "open") {
      const address = toAddress(a.url);
      if (!address) throw new BrowserError(`“${a.url.slice(0, 100)}” isn't a web address.`);
      return s.open(address);
    }
    if (a.do === "read") {
      out[a.as] = (await s.text(a.target ? await s.find(a.target) : null)).slice(0, 100_000);
      return [];
    }
    const ref = await s.find(a.target);
    if (a.do === "click") return s.click(ref);
    if (a.do === "choose") return s.choose(ref, a.option);
    if ((await s.info(ref))?.secret) throw new BrowserError("PexVeth doesn't fill in passwords or card details.");
    return s.type(ref, a.text, a.enter);
  }
}
