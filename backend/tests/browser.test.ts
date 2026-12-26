import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AgentResponseSchema, AuthResponseSchema, ConversationDetailSchema, type BrowserAction, type BrowserTarget } from "@pexveth/api-contracts";
import { BrowserService, findBrowser } from "../services/browser/service";
import type { ChatTool, ToolContext } from "../services/chat/tools";
import { siteOf, toAddress, type BrowserSession } from "../services/browser/session";
import { OpenAICompatibleAdapter } from "../providers/openai-compatible";
import { startFakeProvider } from "./fixtures/fake-openai-server";
import { createTestContext } from "./helpers";

/** A real browser, without a window. */
const path = process.env.BROWSER_PATH ?? findBrowser()?.path ?? (existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const args = ["--headless=new", "--disable-gpu", "--disable-component-update", "--disable-background-networking", ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])];

const HOME = `<title>Shop</title><h1>Lamps</h1>
<a href="/lamp">Red lamp</a> <a href="/away">Partner</a> <a href="/lamp" target="_blank">New tab</a> <a href="/direct" id="direct">Other site</a>
<form action="/search"><input name="q" placeholder="Search"><button>Find</button></form>
<form method="post" action="/order"><label>Address <input name="address"></label>
  <label><input type="checkbox" name="gift"> Gift</label>
  <select name="size" aria-label="Size"><option>Small</option><option>Large</option></select>
  <button id="buy">Buy now</button></form>
<button onclick="out.textContent = confirm('Delete all?') ? 'deleted' : 'kept'">Delete</button> <button hidden>Secret</button>
<div id="host"></div><p id="out">Nothing yet</p>
<script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<button>Inside</button>'; globalThis.pv = 'the page cannot reach ours'</script>`;
const SIGN_IN = `<title>Sign in</title><form method="post"><input name="user" aria-label="Email"><input type="password" aria-label="Password"><button>Sign in</button></form>`;

let server: Server;
let base: string;
let other: string;
let dir: string;
const hits: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pexveth-browser-"));
  server = createServer((req, res) => {
    const host = req.headers.host!;
    void body(req).then((sent) => {
      hits.push(`${req.method} ${host.startsWith("localhost") ? "other" : ""}${req.url}${sent ? ` ${sent}` : ""}`);
      const page = (html: string) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
      if (req.url === "/away") return res.writeHead(302, { location: `${other}/` }).end();
      if (req.url === "/login") return page(SIGN_IN);
      if (req.url === "/lamp") return page(`<title>Red lamp</title><p id="price">€20</p>${"<p>filler</p>".repeat(1_500)}<p>the end</p>`);
      if (req.url?.startsWith("/search")) return page(`<title>Results</title>Found for ${req.url}`);
      if (req.url === "/order") return page(`<title>Thanks</title>Ordered: ${sent}`);
      page(HOME.replace("/direct", `${other}/`));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  // Another name for the same server is another site.
  other = `http://localhost:${port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const body = async (req: IncomingMessage) => {
  let s = "";
  for await (const c of req) s += String(c);
  return decodeURIComponent(s);
};

it("knows a web address from anything else", () => {
  expect(toAddress("example.com/a")).toBe("https://example.com/a");
  expect(toAddress("localhost:3000")).toBe("http://localhost:3000/");
  for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "", "data:text/html,x"]) expect([bad, toAddress(bad)]).toEqual([bad, null]);
  expect(siteOf("https://www.example.com:8443/x")).toBe("example.com:8443");
});

it("is off on a shared server", async () => {
  const ctx = await createTestContext();
  const res = await ctx.app.inject({ method: "GET", url: "/v1/browser" });
  await ctx.close();
  expect(res.statusCode).toBe(401);
  const shared = new BrowserService(false, { dir });
  expect(await shared.tools("u")).toEqual([]);
  expect((await shared.status("u")).available).toBe(false);
});

describe.skipIf(!path)("the agents' browser", () => {
  let browser: BrowserService;
  let tools: ChatTool[];
  beforeAll(async () => {
    browser = new BrowserService(true, { dir, path, args, patienceMs: 800 });
    tools = await browser.tools("ada");
  });
  afterAll(() => browser.closeAll());

  const tool = (name: string) => tools.find((t) => t.definition.name === `browser_${name}`)!;
  const asks = (name: string, a: Record<string, unknown>) => {
    const { approval } = tool(name);
    return typeof approval === "function" ? approval(a) : approval;
  };
  const use = (name: string, a: Record<string, unknown> = {}, approved = false) => tool(name).run(a, { ownerId: "ada", approved } as ToolContext);
  const refOf = (view: string, what: string) => Number(new RegExp(`\\[(\\d+)\\] ${what}`).exec(view)?.[1] ?? NaN);

  it("asks before a new site, then reads the page and follows links freely", async () => {
    expect(asks("open", { url: base })).toBe(true);
    expect(tool("open").describe({ url: base })).toContain(siteOf(base)!);
    await expect(use("open", { url: base })).rejects.toThrow(/needs the user's approval/);
    expect(hits).toEqual([]);
    const home = await use("open", { url: base }, true);
    expect(home).toContain("Page: Shop");
    expect(home).toMatch(/\[\d+\] link “Red lamp”/);
    expect(home).toMatch(/\[\d+\] button “Inside”/);
    expect(home).toContain("choices: Small | Large");
    expect(home).not.toContain("Secret");
    expect(asks("open", { url: `${base}/lamp` })).toBe(false);

    const link = { ref: refOf(home, "link “Red lamp”") };
    expect(asks("click", link)).toBe(false);
    const lamp = await use("click", link);
    expect(lamp).toContain("€20");
    expect(lamp).toMatch(/more characters/);
    expect(await use("look", { find: "the end" })).toContain("the end");
    expect(await use("back")).toContain("Page: Shop");
    // A link that wants a new tab stays in this one.
    expect(await use("click", { ref: refOf(await use("look"), "link “New tab”") })).toContain("Page: Red lamp");
    await use("back");
  });

  it("stops at the door of a site that isn't allowed, by link or by redirect", async () => {
    const before = hits.length;
    for (const name of ["Other site", "Partner"]) {
      const view = await use("click", { ref: refOf(await use("look"), `link “${name}”`) });
      expect(view).toContain(`leads to ${siteOf(other)}`);
      expect(view).toContain("Page: Shop");
    }
    expect(hits.slice(before).some((h) => h.includes("other"))).toBe(false);
  });

  it("asks before pressing what isn't a link or a search, and says what it is", async () => {
    let view = await use("look");
    const search = refOf(view, "field “Search”");
    expect(asks("type", { ref: search, text: "x", enter: true })).toBe(false);
    expect(await use("type", { ref: search, text: "blue lamp", enter: true })).toContain("Found for /search?q=blue+lamp");
    view = await use("back");
    view = await use("type", { ref: refOf(view, "field “Address”"), text: "Main St 1" });
    view = await use("click", { ref: refOf(view, "check “Gift”") });
    view = await use("choose", { ref: refOf(view, "choice “Size”"), option: "large" });
    const buy = { ref: refOf(view, "button “Buy now”") };
    expect(asks("click", buy)).toBe(true);
    expect(asks("type", { ref: refOf(view, "field “Address”"), text: "x", enter: true })).toBe(true);
    expect(tool("click").describe(buy)).toBe(`Press “Buy now” on ${siteOf(base)}`);
    await expect(use("click", buy)).rejects.toThrow(/needs the user's approval/);
    expect(hits.some((h) => h.startsWith("POST"))).toBe(false);
    expect(await use("click", buy, true)).toContain("Ordered: address=Main+St+1&gift=on&size=Large");
  });

  it("won't press something else that took the place of what was approved", async () => {
    const view = await use("open", { url: base });
    const buy = { ref: refOf(view, "button “Buy now”") };
    const s: BrowserSession = await browser.session("ada");
    await s.cdp.send("Page.navigate", { url: `javascript:void(buy.textContent='Delete my account')` }, (s as unknown as { current: string }).current);
    await new Promise((r) => setTimeout(r, 200));
    await expect(use("click", buy, true)).rejects.toThrow(/no longer on the page/);
  });

  it("answers Cancel to a question from the page, and says so", async () => {
    const view = await use("open", { url: base });
    const after = await use("click", { ref: refOf(view, "button “Delete”") }, true);
    expect(after).toContain("answered Cancel");
    expect(after).toContain("kept");
  });

  it("leaves passwords to the user", async () => {
    const view = await use("open", { url: `${base}/login` });
    expect(view).toContain("Ask the user to sign in themselves");
    await expect(use("type", { ref: refOf(view, "field “Password”"), text: "hunter2" })).rejects.toThrow(/Only the user/);
  });

  it("doesn't read a site the user went to on their own", async () => {
    await browser.show("ada", `${other}/lamp`, false);
    const s = await browser.session("ada");
    for (let i = 0; i < 50 && s.site !== siteOf(other); i++) await new Promise((r) => setTimeout(r, 50));
    await expect(use("look")).rejects.toThrow(/isn't allowed yet/);
    expect(await browser.status("ada")).toMatchObject({ running: true, sites: [siteOf(base)], browser: "Your chosen browser" });
  });

  it("records what the user does, without passwords, and does it again", async () => {
    await browser.show("ada", base, true);
    const s = await browser.session("ada");
    const wait = waitUntil;
    await wait(() => s.url === `${base}/`);
    // The user's own hands: real presses and keys, outside anything an agent does.
    const byHand = async (kind: BrowserTarget["kind"], name: string, text?: string, enter = false) => {
      const ref = await s.find({ css: "", kind, name });
      if (text === undefined) await s.click(ref);
      else await s.type(ref, text, enter);
    };
    await byHand("field", "Address", "Main St 2");
    await byHand("button", "Buy now");
    await wait(() => s.url === `${base}/order`);
    await s.pick();
    const { x, y } = { x: 20, y: 15 };
    const session = (s as unknown as { current: string }).current;
    for (const type of ["mousePressed", "mouseReleased"]) await s.cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, session);
    await wait(() => s.recording!.at(-1)!.do === "read");
    const actions = await browser.stopRecording("ada");
    expect(actions.map((a) => a.do)).toEqual(["open", "type", "click", "read"]);
    expect(actions[1]).toMatchObject({ text: "Main St 2", target: { kind: "field", name: "Address" } });

    hits.length = 0;
    const edited = actions.map((a): BrowserAction => (a.do === "type" ? { ...a, text: "Elm St 3" } : a));
    const out = await browser.replay("ada", edited, new AbortController().signal);
    expect(out.text).toContain("address=Elm+St+3");
    expect(hits.some((h) => h.startsWith("POST /order address=Elm+St+3"))).toBe(true);

    await browser.show("ada", `${base}/login`, true);
    await wait(() => s.url === `${base}/login`);
    await byHand("field", "Email", "ada");
    await byHand("field", "Password", "hunter2");
    await byHand("field", "Email", "ada2");
    expect(JSON.stringify(await browser.stopRecording("ada"))).not.toContain("hunter2");
  });

  it("says which step failed, and keeps to the sites it was shown", async () => {
    const go = (...a: BrowserAction[]) => browser.replay("ada", a, new AbortController().signal);
    const open: BrowserAction = { do: "open", url: base };
    await expect(go(open, { do: "click", target: { css: "#nope", kind: "button", name: "Gone" } })).rejects.toThrow(/Step 2: Couldn't find “Gone”/);
    await expect(go(open, { do: "click", target: { css: "#direct", kind: "link", name: "Other site" } })).rejects.toThrow(new RegExp(`Step 2: It leads to ${siteOf(other)}.*Open`));
    await expect(go({ do: "open", url: `${base}/login` }, { do: "click", target: { css: "", kind: "link", name: "My orders" } })).rejects.toThrow(/sign in once in the agents' browser/);
    // The place moved, but only one thing still says it.
    expect(await go(open, { do: "click", target: { css: "p > b", kind: "link", name: "Red lamp" } }, { do: "read", as: "price", target: { css: "#price", kind: "text", name: "" } })).toEqual({ price: "€20" });
  });

  it("notices when the window is closed, forgets the allowed sites, and can open again", async () => {
    await browser.close("ada");
    expect(await browser.status("ada")).toMatchObject({ running: false, sites: [] });
    expect(asks("open", { url: base })).toBe(true);
    expect(await use("open", { url: base }, true)).toContain("Page: Shop");
    await browser.clear("ada");
    expect(existsSync(join(dir, "ada"))).toBe(false);
  });
});

async function waitUntil(test: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (test()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("waited too long");
}

describe.skipIf(!path)("an agent with the Browser tool", () => {
  it("shows in words what a press would do, and does it only once approved", async () => {
    const fake = await startFakeProvider();
    const adapter = new OpenAICompatibleAdapter({ id: "openrouter", displayName: "Fake", locality: "cloud", baseUrl: fake.baseUrl, freeTier: "pricing_field" });
    const ctx = await createTestContext({ MCP_ENABLED: "true" }, undefined, {
      providers: [{ id: "openrouter", displayName: "Fake", locality: "cloud", adapter }],
      routerOptions: { sleep: async () => {}, maxRetries: 0 },
      browserOptions: { dir, path: path!, args },
    });
    try {
      const joined = await ctx.app.inject({ method: "POST", url: "/v1/auth/register", payload: { email: "b@example.com", password: "a-strong-password-1", device: { name: "t", platform: "web" } } });
      const headers = { authorization: `Bearer ${AuthResponseSchema.parse(joined.json()).tokens.accessToken}` };
      const call = (method: "GET" | "POST" | "DELETE", url: string, payload?: object) => ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
      const { agent } = AgentResponseSchema.parse((await call("POST", "/v1/agents", { name: "Web", description: "", instructions: "Help.", icon: "globe", color: "lime", modelRef: "openrouter:tool-model", tools: ["browser"], starters: [], routine: null })).json());
      const chat = (await call("POST", "/v1/conversations", { title: "t", agentId: agent.id })).json().conversation.id as string;
      const say = (payload: object) => call("POST", `/v1/conversations/${chat}/reply`, { model: "auto", ...payload });
      const messages = async () => ConversationDetailSchema.parse((await call("GET", `/v1/conversations/${chat}`)).json()).messages;
      const waiting = async () => (await messages()).findLast((m) => m.status === "awaiting_approval")!.toolCalls![0]!;

      await say({ content: `TOOL browser_open {"url":"${base}"}` });
      const open = await waiting();
      expect(open).toMatchObject({ needsApproval: true, summary: expect.stringContaining(siteOf(base)!) });
      await say({ toolDecisions: [{ id: open.id, approve: true }] });
      const page = (await messages()).findLast((m) => m.role === "tool")!.content;
      const press = (what: string) => say({ content: `TOOL browser_click {"ref":${/\[(\d+)\]/.exec(page.split("\n").find((l) => l.includes(what))!)![1]}}` });

      hits.length = 0;
      await press("Buy now");
      const buy = await waiting();
      expect(buy.summary).toBe(`Press “Buy now” on ${siteOf(base)}`);
      await say({ toolDecisions: [{ id: buy.id, approve: false }] });
      expect(hits).toEqual([]);
      await press("Red lamp");
      expect((await messages()).findLast((m) => m.role === "tool")!.content).toContain("Page: Red lamp");

      expect((await call("GET", "/v1/browser")).json()).toMatchObject({ available: true, running: true, url: `${base}/lamp`, recording: null });
      expect((await call("POST", "/v1/browser", { url: "file:///etc/passwd" })).statusCode).toBe(400);
      expect((await call("POST", "/v1/browser/pick")).statusCode).toBe(409);
      expect((await call("DELETE", "/v1/browser?data=true")).json()).toMatchObject({ running: false, sites: [] });
    } finally {
      await ctx.close();
      await fake.close();
    }
  });
});
