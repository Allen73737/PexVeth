import { Cdp, type Params } from "./cdp";
import { PAGE_SCRIPT } from "./page-script";
import type { BrowserAction, BrowserTarget } from "@pexveth/api-contracts";
import { BROWSER_MAX_ACTIONS } from "@pexveth/api-contracts";

/** Something the model or the workflow can be told about, as opposed to a fault in PexVeth. */
export class BrowserError extends Error {}

export interface Item {
  ref: number;
  kind: "link" | "button" | "field" | "choice" | "check";
  name: string;
  /** Follows a link or sends a search; anything else does something. */
  plain: boolean;
  /** A password, card or code field. Only the person fills these in. */
  secret: boolean;
  /** Enter in this field only sends a search. */
  enterPlain: boolean;
  value?: string;
  options?: string[];
  href?: string;
}
export interface View {
  url: string;
  title: string;
  items: Item[];
  text: string;
  signIn: boolean;
}

interface Tab {
  sessionId: string;
  /** Also the id of the page's main frame. */
  targetId: string;
  url: string;
  world: number | null;
}

const WORLD = "pexveth";
const SETTLE_MS = 10_000;
const QUIET_MS = 400;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The site a web address belongs to, as shown to the person; null when it isn't a web page. */
export function siteOf(address: string): string | null {
  try {
    const u = new URL(address);
    return u.protocol === "https:" || u.protocol === "http:" ? u.host.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/** Adds https:// to `example.com`, and http:// to an address on this PC. */
export function toAddress(typed: string): string | null {
  const t = typed.trim();
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `${/^(localhost|127\.0\.0\.1)([:/]|$)/i.test(t) ? "http" : "https"}://${t}`;
  return siteOf(full) ? new URL(full).href : null;
}

/** One open browser window with a profile of its own. */
export class BrowserSession {
  private readonly tabs = new Map<string, Tab>();
  private current: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** While an agent acts: the site a page tried to move to without permission. */
  private acting: { sites: Set<string>; blocked: string | null; dialog: string | null } | null = null;
  recording: BrowserAction[] | null = null;
  private recordedAt = 0;
  /** Sites agents may use. Forgotten when the window closes. */
  readonly sites = new Set<string>();

  private constructor(
    readonly cdp: Cdp,
    /** How long to wait for something recorded to appear. */
    private readonly patienceMs: number,
  ) {}

  static async start(path: string, args: string[], patienceMs = 5_000): Promise<BrowserSession> {
    const s = new BrowserSession(Cdp.launch(path, args), patienceMs);
    s.cdp.onEvent = (method, params, id) => s.event(method, params, id);
    await s.cdp.send("Browser.setDownloadBehavior", { behavior: "deny" });
    // New tabs wait until the rules below apply to them.
    await s.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    for (let i = 0; i < 100 && !s.current; i++) await pause(50);
    if (!s.current) throw new BrowserError("The browser opened without a page.");
    return s;
  }

  get url(): string | null {
    return this.tab?.url ?? null;
  }
  get site(): string | null {
    return siteOf(this.url ?? "");
  }
  private get tab(): Tab | null {
    return (this.current && this.tabs.get(this.current)) || null;
  }

  async close(): Promise<void> {
    if (this.cdp.closed) return;
    const { child } = this.cdp;
    const gone = new Promise<void>((r) => child.once("exit", () => r()));
    // Asked to close itself, it saves its sign-ins first.
    this.cdp.send("Browser.close").catch(() => {});
    await Promise.race([gone, pause(5_000).then(() => child.kill())]);
  }

  /** The person goes somewhere themselves, so no site needs allowing. */
  async visit(address: string): Promise<void> {
    await this.cdp.send("Page.navigate", { url: address }, this.need().sessionId);
  }

  async front(): Promise<void> {
    await this.cdp.send("Page.bringToFront", {}, this.need().sessionId);
  }

  /** Runs one thing at a time, with pages kept to `sites`. */
  act<T>(sites: Set<string>, work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      this.acting = { sites, blocked: null, dialog: null };
      try {
        return await work();
      } catch (err) {
        throw this.cdp.closed ? new BrowserError("The browser window was closed.") : err;
      } finally {
        this.acting = null;
      }
    });
    this.queue = next.catch(() => {});
    return next;
  }

  /** What the page tried that wasn't allowed or was answered for it, since the last look. */
  private notes(): string[] {
    const a = this.acting;
    if (!a) return [];
    const said = [
      ...(a.blocked ? [`It leads to ${a.blocked}, which isn't allowed yet. Use browser_open with that address to ask.`] : []),
      ...(a.dialog ? [a.dialog] : []),
    ];
    a.blocked = a.dialog = null;
    return said;
  }

  async open(address: string): Promise<string[]> {
    const tab = this.need();
    const { errorText } = await this.cdp.send<{ errorText?: string }>("Page.navigate", { url: address }, tab.sessionId);
    const notes = this.notes();
    if (errorText && !notes.length) throw new BrowserError(`The page didn't open (${errorText.replace(/^net::/, "")}).`);
    await this.settle();
    return [...notes, ...this.notes()];
  }

  async back(): Promise<string[]> {
    const tab = this.need();
    const h = await this.cdp.send<{ currentIndex: number; entries: { id: number; url: string }[] }>("Page.getNavigationHistory", {}, tab.sessionId);
    const entry = h.entries[h.currentIndex - 1];
    if (!entry || !siteOf(entry.url)) throw new BrowserError("There is no earlier page.");
    await this.cdp.send("Page.navigateToHistoryEntry", { entryId: entry.id }, tab.sessionId);
    await this.settle();
    return this.notes();
  }

  look(find = ""): Promise<View> {
    return this.run<View>(`pv.look(${JSON.stringify(find)})`);
  }

  async down(): Promise<boolean> {
    const moved = await this.run<boolean>("pv.down()");
    await this.settle();
    return moved;
  }

  info(ref: number): Promise<Omit<Item, "ref"> | null> {
    return this.run(`pv.info(${Number(ref)})`);
  }

  /** The number of a recorded target on this page, waiting a little for it to appear. */
  async find(target: BrowserTarget): Promise<number> {
    for (const until = Date.now() + this.patienceMs; ; ) {
      const ref = await this.run<number>(`pv.find(${JSON.stringify(target)})`);
      if (ref >= 0) return ref;
      if (Date.now() >= until) throw new BrowserError(`Couldn't find “${target.name || target.css}” on ${this.site ?? "the page"}. The page may have changed.`);
      await pause(250);
    }
  }

  text(ref: number | null): Promise<string> {
    return this.run<string>(ref === null ? "pv.look('').text" : `pv.text(${ref})`);
  }

  async click(ref: number): Promise<string[]> {
    const at = await this.run<{ x: number; y: number } | { covered: string }>(`pv.point(${ref})`);
    if ("covered" in at) throw new BrowserError(`Couldn't press it. ${at.covered}`);
    const { sessionId } = this.need();
    const mouse = (type: string, extra: Params = {}) => this.cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, ...extra }, sessionId);
    await mouse("mouseMoved");
    await mouse("mousePressed", { button: "left", clickCount: 1 });
    await mouse("mouseReleased", { button: "left", clickCount: 1 });
    await this.settle();
    return this.notes();
  }

  async type(ref: number, text: string, enter: boolean): Promise<string[]> {
    if (!(await this.run<boolean>(`pv.focus(${ref})`))) throw new BrowserError("That field can't be typed into.");
    const { sessionId } = this.need();
    const key = (k: { key: string; code: string; windowsVirtualKeyCode: number; text?: string }) =>
      this.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...k }, sessionId).then(() => this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...k, text: undefined }, sessionId));
    if (text) await this.cdp.send("Input.insertText", { text }, sessionId);
    else await key({ key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
    if (enter) await key({ key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await this.settle();
    return this.notes();
  }

  async choose(ref: number, option: string): Promise<string[]> {
    if (!(await this.run<boolean>(`pv.choose(${ref}, ${JSON.stringify(option)})`))) throw new BrowserError(`There is no choice called “${option}”.`);
    await this.settle();
    return this.notes();
  }

  // ---------------------------------------------------------------- recording

  async record(address: string): Promise<void> {
    this.recording = [{ do: "open", url: address }];
    this.recordedAt = Date.now();
    for (const t of this.tabs.values()) await this.bind(t);
    await this.visit(address);
  }

  /** The next click chooses text to read instead of pressing. */
  async pick(): Promise<void> {
    if (!this.recording) throw new BrowserError("Start recording first.");
    await this.run("pv.pick(true)");
    await this.front();
  }

  stopRecording(): BrowserAction[] {
    const steps = this.recording ?? [];
    this.recording = null;
    for (const t of this.tabs.values()) void this.cdp.send("Runtime.removeBinding", { name: "pvRecord" }, t.sessionId).catch(() => {});
    return steps;
  }

  private bind(t: Tab) {
    return this.cdp.send("Runtime.addBinding", { name: "pvRecord", executionContextName: WORLD }, t.sessionId);
  }

  private recorded(raw: string): void {
    const steps = this.recording;
    if (!steps || steps.length >= BROWSER_MAX_ACTIONS) return;
    this.recordedAt = Date.now();
    const e = JSON.parse(raw) as BrowserAction | { do: "secret" };
    if (e.do === "secret") return;
    const last = steps.at(-1);
    if (e.do === "read") {
      const n = steps.filter((s) => s.do === "read").length + 1;
      steps.push({ ...e, as: `text${n > 1 ? n : ""}` });
    } else if (e.do === "type" && last?.do === "type" && last.target.css === e.target.css && !last.enter) steps[steps.length - 1] = e;
    // A field reports its text once more when Enter leaves the page.
    else if (e.do === "type" && !e.enter && last?.do === "type" && last.enter && last.target.css === e.target.css && last.text === e.text) return;
    else steps.push(e);
  }

  // ---------------------------------------------------------------- the browser's side

  private event(method: string, p: Params, sessionId: string | undefined): void {
    const quiet = (call: Promise<unknown>) => void call.catch(() => {});
    if (method === "Target.attachedToTarget") {
      const info = p.targetInfo as { targetId: string; type: string; url: string };
      const id = p.sessionId as string;
      quiet(info.type === "page" ? this.attach({ sessionId: id, targetId: info.targetId, url: info.url, world: null }) : this.cdp.send("Runtime.runIfWaitingForDebugger", {}, id));
      return;
    }
    if (method === "Target.detachedFromTarget") {
      this.tabs.delete(p.sessionId as string);
      if (this.current === p.sessionId) this.current = [...this.tabs.keys()].at(-1) ?? null;
      return;
    }
    const tab = sessionId ? this.tabs.get(sessionId) : undefined;
    if (!tab) return;
    if (method === "Fetch.requestPaused") {
      const { url } = p.request as { url: string };
      const site = siteOf(url);
      const stop = this.acting && p.frameId === tab.targetId && !(site && this.acting.sites.has(site));
      if (stop) this.acting!.blocked = site ?? url.slice(0, 100);
      // Aborting leaves the page where it was; the request itself is never sent.
      quiet(this.cdp.send(stop ? "Fetch.failRequest" : "Fetch.continueRequest", { requestId: p.requestId, ...(stop ? { errorReason: "Aborted" } : {}) }, tab.sessionId));
    } else if (method === "Page.frameNavigated") {
      const frame = p.frame as { id: string; parentId?: string; url: string };
      if (frame.parentId) return;
      tab.url = frame.url;
      tab.world = null;
      // The person used the address bar or a bookmark: nothing on the page led here.
      if (this.recording && Date.now() - this.recordedAt > 4_000 && siteOf(frame.url)) this.recording.push({ do: "open", url: frame.url });
      if (this.recording) this.recordedAt = Math.max(this.recordedAt, Date.now() - 2_000);
    } else if (method === "Page.navigatedWithinDocument") {
      if (p.frameId === tab.targetId) tab.url = p.url as string;
    } else if (method === "Page.javascriptDialogOpening" && this.acting) {
      const accept = p.type === "alert" || p.type === "beforeunload";
      if (p.type !== "beforeunload") this.acting.dialog = `The page showed a message${accept ? "" : " and it was answered Cancel; ask the user to answer it themselves in the browser window"}: “${String(p.message).slice(0, 300)}”`;
      quiet(this.cdp.send("Page.handleJavaScriptDialog", { accept }, tab.sessionId));
    } else if (method === "Runtime.bindingCalled" && p.name === "pvRecord") this.recorded(p.payload as string);
  }

  private async attach(tab: Tab): Promise<void> {
    const on = (method: string, params: Params = {}) => this.cdp.send(method, params, tab.sessionId);
    this.tabs.set(tab.sessionId, tab);
    await Promise.all([
      on("Page.enable"),
      on("Runtime.enable"),
      on("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] }),
      ...(this.recording ? [this.bind(tab)] : []),
      on("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_SCRIPT, worldName: WORLD }),
    ]);
    // The newest tab is the one in front.
    this.current = tab.sessionId;
    await on("Runtime.runIfWaitingForDebugger");
  }

  private need(): Tab {
    if (!this.tab) throw new BrowserError("The browser has no open tab.");
    return this.tab;
  }

  /** Runs our own code in our own world, making it again after the page changed. */
  private async run<T>(expression: string): Promise<T> {
    for (let i = 0; ; i++) {
      const tab = this.need();
      try {
        if (tab.world === null) {
          const { executionContextId } = await this.cdp.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: tab.targetId, worldName: WORLD }, tab.sessionId);
          await this.cdp.send("Runtime.evaluate", { expression: PAGE_SCRIPT, contextId: executionContextId }, tab.sessionId);
          tab.world = executionContextId;
        }
        const r = await this.cdp.send<{ result: { value?: T }; exceptionDetails?: { exception?: { description?: string } } }>(
          "Runtime.evaluate",
          { expression, contextId: tab.world, returnByValue: true, awaitPromise: true },
          tab.sessionId,
        );
        if (r.exceptionDetails) throw new BrowserError("The page changed. Look again.");
        return r.result.value as T;
      } catch (err) {
        tab.world = null;
        if (err instanceof BrowserError || this.cdp.closed || i >= 3) throw err;
        await pause(200);
      }
    }
  }

  /** Waits until the page has loaded and stopped changing, but not for ever: some never stop. */
  private async settle(): Promise<void> {
    const until = Date.now() + SETTLE_MS;
    let last = "";
    let since = Date.now();
    await pause(150);
    while (Date.now() < until) {
      const now = await this.run<string>("document.readyState + pv.changes + location.href").catch((err) => {
        if (this.cdp.closed) throw err;
        return "";
      });
      if (now !== last) [last, since] = [now, Date.now()];
      else if (now.startsWith("complete") && Date.now() - since >= QUIET_MS) return;
      await pause(100);
    }
  }
}
