import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autocompletion, completionStatus, currentCompletions, startCompletion } from "@codemirror/autocomplete";
import { forEachDiagnostic } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Native from "./native";

type Rpc = { id?: number; method?: string; params?: Record<string, never>; result?: unknown };
let installed: string[] = [];
let started: string[] = [];
/** What a pretend server answers, by method. */
let answers: Record<string, unknown> = {};
/** Done before a pretend server answers. */
let whenAsked: Record<string, () => Promise<void>> = {};
let received: Rpc[] = [];
let onMessage: (e: { id: number; message: string }) => void = () => {};
let onExit: (e: { id: number }) => void = () => {};
let nextId = 0;
const disk = new Map<string, string>();
/** When set, messages go to this real program instead. */
let real: { command: string; args: string[]; cwd: string } | null = null;
const processes = new Map<number, ChildProcess>();

vi.mock("./native", async (orig) => ({
  ...(await orig<typeof Native>()),
  onLsp: vi.fn(async (m: typeof onMessage, e: typeof onExit) => void ((onMessage = m), (onExit = e))),
  lspInstalled: vi.fn(async () => installed),
  lspStopAll: vi.fn(async () => {}),
  lspStop: vi.fn(async (id: number) => void processes.get(id)?.kill()),
  lspStart: vi.fn(async (_root: string, server: string) => {
    started.push(server);
    const id = ++nextId;
    if (real) {
      const child = spawn(real.command, real.args, { cwd: real.cwd, stdio: ["pipe", "pipe", "ignore"] });
      let buffer = Buffer.alloc(0);
      child.stdout.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        for (;;) {
          const head = buffer.indexOf("\r\n\r\n");
          const size = Number(/content-length: (\d+)/i.exec(buffer.subarray(0, head).toString())?.[1]);
          if (head < 0 || buffer.length < head + 4 + size) return;
          onMessage({ id, message: buffer.subarray(head + 4, head + 4 + size).toString("utf8") });
          buffer = buffer.subarray(head + 4 + size);
        }
      });
      processes.set(id, child);
    }
    return id;
  }),
  lspSend: vi.fn(async (id: number, message: string) => {
    const m = JSON.parse(message) as Rpc;
    received.push(m);
    const child = processes.get(id);
    if (child) return void child.stdin!.write(`Content-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`);
    const act = m.method && whenAsked[m.method];
    if (act) return void act().then(() => onMessage({ id, message: JSON.stringify({ id: m.id, result: null }) }));
    if (m.id !== undefined && m.method && m.method in answers) queueMicrotask(() => onMessage({ id, message: JSON.stringify({ id: m.id, result: answers[m.method!] }) }));
  }),
  readFile: vi.fn(async (_r: string, path: string) => {
    if (!disk.has(path)) throw new Error("gone");
    return { content: disk.get(path)!, binary: false, size: 1, modifiedMs: 1 };
  }),
}));

const { applyEdits, editsOf, enterFolder, fromUri, plainHelp, placesOf, serverFor, toUri, useCode } = await import("./lsp");
const { applyAction, askFixes, findUses, format, goToDefinition, intelligence, useFixes } = await import("./intelligence");
const { CodeMenu, FixesDialog, RenameDialog, UsesPanel } = await import("./CodeMenu");
const { useStudio } = await import("./store");
const { useNotifications } = await import("../../stores/notifications");
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const ROOT = "C:\\My shop";
const uri = (p: string) => `file:///c%3A/My%20shop/${p}`;
const range = (line: number, from: number, to: number) => ({ start: { line, character: from }, end: { line, character: to } });
const views: EditorView[] = [];
const edit = (path: string, doc: string, at = 0) => {
  const view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: at }, extensions: [autocompletion(), intelligence(path)] }), parent: document.body });
  views.push(view);
  return view;
};
const sent = (method: string) => received.filter((m) => m.method === method);

beforeEach(() => {
  installed = ["typescript"];
  started = [];
  received = [];
  whenAsked = {};
  real = null;
  disk.clear();
  answers = { initialize: { capabilities: { hoverProvider: true, definitionProvider: true, referencesProvider: true, renameProvider: true, completionProvider: { triggerCharacters: ["."] } } } };
  enterFolder(null);
  useNotifications.setState({ items: [] });
  useStudio.setState({ root: { path: ROOT, name: "shop", trusted: true }, tabs: [], activePath: null });
});
afterEach(() => {
  cleanup();
  for (const v of views.splice(0)) v.destroy();
  enterFolder(null);
});

describe("addresses and edits", () => {
  it("turns paths into addresses and back, in the forms servers use", () => {
    expect(toUri(ROOT, "src/a b.ts")).toBe("file:///C%3A/My%20shop/src/a%20b.ts");
    for (const u of ["file:///C%3A/My%20shop/src/a%20b.ts", "file:///c:/My%20shop/src/a%20b.ts"]) expect(fromUri(ROOT, u)).toBe("src/a b.ts");
    expect(fromUri(ROOT, "file:///c:/My%20shop2/x.ts")).toBeNull();
    expect(toUri("/home/é", "x.ts")).toBe("file:///home/%C3%A9/x.ts");
    expect(fromUri("/home/a", "file:///home/A/x.ts")).toBeNull();
    expect(toUri("\\\\nas\\code", "x.ts")).toBe("file://nas/code/x.ts");
    expect(fromUri("\\\\nas\\code", "file://nas/code/x.ts")).toBe("x.ts");
  });

  it("applies edits from the end, and refuses a change that isn't all inside the folder", () => {
    expect(applyEdits("a b\r\nb a", [{ range: range(0, 0, 1), newText: "long" }, { range: range(1, 2, 3), newText: "long" }])).toBe("long b\r\nb long");
    const e = { range: range(0, 0, 1), newText: "x" };
    expect([...editsOf(ROOT, { documentChanges: [{ textDocument: { uri: uri("a.ts") }, edits: [e] }] })!.keys()]).toEqual(["a.ts"]);
    expect(editsOf(ROOT, { changes: { [uri("a.ts")]: [e], "file:///c%3A/other.ts": [e] } })).toBeNull();
    expect(editsOf(ROOT, { documentChanges: [{ kind: "rename" }] })).toBeNull();
    expect(placesOf(ROOT, { targetUri: uri("a.ts"), targetSelectionRange: range(3, 1, 2) })).toMatchObject([{ path: "a.ts", range: { start: { line: 3 } } }]);
    expect(plainHelp({ kind: "markdown", value: "```ts\nconst a: number\n```\n**Adds** `x`, see [docs](http://x)" })).toBe("const a: number\n\nAdds x, see docs");
    expect([serverFor("a.tsx")?.language("a.tsx"), serverFor("a.mjs")?.language("a.mjs"), serverFor("a.md")]).toEqual(["typescriptreact", "javascript", null]);
  });
});

describe("in the editor", () => {
  it("opens the file with the server, sends typing before asking, and shows problems", async () => {
    const view = edit("src/a.ts", "let total = 1;", 5);
    await waitFor(() => expect(sent("textDocument/didOpen")).toHaveLength(1));
    onMessage({ id: nextId, message: JSON.stringify({ method: "textDocument/publishDiagnostics", params: { uri: uri("src/a.ts"), diagnostics: [{ range: range(0, 4, 90), severity: 1, message: "Unused" }] } }) });
    const seen: string[] = [];
    forEachDiagnostic(view.state, (d, from, to) => seen.push(`${from}-${to} ${d.message}`));
    expect(seen).toEqual(["4-14 Unused"]);
    // Drawn, too: that fails when two versions of the editor library are installed.
    expect(view.contentDOM.querySelector(".cm-lintRange-error")?.textContent).toBe("total = 1;");

    answers["textDocument/references"] = [{ uri: uri("src/a.ts"), range: range(0, 4, 9) }, { uri: uri("b.ts"), range: range(7, 0, 5) }];
    view.dispatch({ changes: { from: 14, insert: " total;" } });
    expect(sent("textDocument/didChange")).toHaveLength(0);
    await findUses(view, "src/a.ts", 5);
    expect(received.slice(-2).map((m) => m.method)).toEqual(["textDocument/didChange", "textDocument/references"]);
    render(<UsesPanel />);
    expect(screen.getByText("2 uses of total")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "b.ts:8" }));
    expect(useStudio.getState()).toMatchObject({ activePath: "b.ts", reveal: { path: "b.ts", line: 8 } });

    // Another file of the same language uses the same server; closing tells it.
    edit("b.ts", "");
    await waitFor(() => expect(sent("textDocument/didOpen")).toHaveLength(2));
    expect(started).toEqual(["typescript"]);
    view.destroy();
    await waitFor(() => expect(sent("textDocument/didClose")).toHaveLength(1));
    // Closing the folder ends its server, and files still on screen don't start it again.
    enterFolder(null);
    await new Promise((r) => setTimeout(r, 20));
    expect(started).toEqual(["typescript"]);
  });

  it("goes to a definition here, in another file, or says that it is elsewhere", async () => {
    disk.set("b.ts", "");
    const view = edit("a.ts", "one\ntwo", 0);
    answers["textDocument/definition"] = { uri: uri("a.ts"), range: range(1, 1, 2) };
    await goToDefinition(view, "a.ts", 0);
    expect(view.state.selection.main.head).toBe(5);
    answers["textDocument/definition"] = [{ uri: uri("b.ts"), range: range(4, 0, 1) }];
    await goToDefinition(view, "a.ts", 0);
    expect(useStudio.getState().reveal).toEqual({ path: "b.ts", line: 5 });
    answers["textDocument/definition"] = [{ uri: "file:///c%3A/lib/lib.d.ts", range: range(4, 0, 1) }];
    await goToDefinition(view, "a.ts", 0);
    expect(useNotifications.getState().items.at(-1)?.description).toBe("c:/lib/lib.d.ts");
  });

  it("renames in open files without saving any, and in none if one can't be opened", async () => {
    disk.set("a.ts", "total");
    disk.set("b.ts", "use(total)");
    await useStudio.getState().openFile("a.ts");
    const view = edit("a.ts", "total", 2);
    answers["textDocument/rename"] = { changes: { [uri("a.ts")]: [{ range: range(0, 0, 5), newText: "sum" }], [uri("b.ts")]: [{ range: range(0, 4, 9), newText: "sum" }] } };
    render(<RenameDialog />);
    const press = async () => {
      runScopeHandlers(view, new KeyboardEvent("keydown", { key: "F2" }), "editor");
      fireEvent.change(await screen.findByLabelText("New name"), { target: { value: "sum" } });
      fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    };
    const tabs = () => useStudio.getState().tabs.map((t) => [t.path, t.content, t.saved]);
    disk.delete("b.ts");
    await press();
    expect((await screen.findByRole("alert")).textContent).toContain("nothing was changed");
    expect(tabs()[0]).toEqual(["a.ts", "total", "total"]);
    useStudio.getState().closeTab("b.ts");
    disk.set("b.ts", "use(total)");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(tabs()).toEqual([["a.ts", "sum", "total"], ["b.ts", "use(sum)", "use(total)"]]));
    expect(useStudio.getState().activePath).toBe("a.ts");
  });

  it("completes from the server", async () => {
    answers["textDocument/completion"] = { items: [{ label: "length", kind: 5, detail: "number" }, { label: "at", kind: 2, textEdit: { newText: "at()", range: range(0, 2, 3) } }] };
    const view = edit("a.ts", "s.", 2);
    await waitFor(() => expect(sent("textDocument/didOpen")).toHaveLength(1));
    startCompletion(view);
    await waitFor(() => expect(completionStatus(view.state)).toBe("active"));
    expect(currentCompletions(view.state).map((c) => c.label)).toEqual(["length", "at"]);
  });

  it("offers fixes for a problem, also ones the server works out late or does itself, and formats", async () => {
    answers.initialize = { capabilities: { codeActionProvider: { resolveProvider: true }, documentFormattingProvider: true, executeCommandProvider: {} } };
    disk.set("a.ts", "let a = 1");
    await useStudio.getState().openFile("a.ts");
    const view = edit("a.ts", "let a = 1", 0);
    await waitFor(() => expect(sent("textDocument/didOpen")).toHaveLength(1));
    const raw = { range: range(0, 4, 5), severity: 1, message: "Unused", code: 6133, data: { x: 1 } };
    onMessage({ id: nextId, message: JSON.stringify({ method: "textDocument/publishDiagnostics", params: { uri: uri("a.ts"), diagnostics: [raw] } }) });
    render(<FixesDialog />);
    const change = (newText: string) => ({ changes: { [uri("a.ts")]: [{ range: range(0, 0, 9), newText }] } });
    answers["textDocument/codeAction"] = [
      { title: "Organize", command: "organize", arguments: ["a"] },
      { title: "Not now", disabled: { reason: "x" } },
      { title: "Remove it", kind: "quickfix", data: 7 },
    ];
    answers["codeAction/resolve"] = { title: "Remove it", edit: change("") };
    const press = (key: string, more: object) => runScopeHandlers(view, new KeyboardEvent("keydown", { key, ...more }), "editor");
    press(".", { ctrlKey: true });
    const list = await screen.findByRole("list", { name: "What can be done" });
    expect([...list.querySelectorAll("button")].map((b) => b.textContent!.trim())).toEqual(["Remove it", "Organize", "Ask the assistant to fix it"]);
    // Asked about the problem itself, though the cursor is elsewhere on its line.
    expect(sent("textDocument/codeAction")[0]!.params).toMatchObject({ range: range(0, 4, 5), context: { diagnostics: [raw] } });
    fireEvent.click(screen.getByRole("button", { name: "Remove it" }));
    const text = () => useStudio.getState().tabs[0]!.content;
    await waitFor(() => expect(text()).toBe(""));

    // A server may change files only while a command the user chose is running.
    const push = (id: number) => onMessage({ id: nextId, message: JSON.stringify({ id, method: "workspace/applyEdit", params: { edit: change("organized") } }) });
    push(900);
    await waitFor(() => expect(received.find((m) => m.id === 900)?.result).toEqual({ applied: false }));
    act(() => useStudio.getState().setContent("a.ts", "let a = 1"));
    whenAsked["workspace/executeCommand"] = async () => {
      push(901);
      await waitFor(() => expect(received.find((m) => m.id === 901)?.result).toEqual({ applied: true }));
    };
    press(".", { ctrlKey: true });
    fireEvent.click(await screen.findByRole("button", { name: "Organize" }));
    await waitFor(() => expect(text()).toBe("organized"));

    answers["textDocument/formatting"] = [{ range: range(0, 9, 9), newText: ";" }];
    press("F", { shiftKey: true, altKey: true, keyCode: 70 });
    await waitFor(() => expect(view.state.doc.toString()).toBe("let a = 1;"));
  });

  it("says what is missing, looks again when asked, and recovers after a crash", async () => {
    installed = [];
    useStudio.setState({ activePath: "a.ts" });
    render(<CodeMenu />);
    edit("a.ts", "x");
    fireEvent.click(await screen.findByRole("button", { name: /not installed/ }));
    expect(screen.getByText("npm install -g typescript-language-server typescript")).toBeTruthy();
    expect(started).toEqual([]);
    installed = ["typescript"];
    fireEvent.click(screen.getByRole("button", { name: "I installed it" }));
    await screen.findByRole("button", { name: /no problems/ });
    act(() => onExit({ id: nextId }));
    await screen.findByText(/stopped unexpectedly/);
    fireEvent.click(screen.getByRole("button", { name: "Start it again" }));
    await screen.findByRole("button", { name: /no problems/ });
    await waitFor(() => expect(sent("textDocument/didOpen")).toHaveLength(2));
  });

  it("starts nothing in a folder that isn't trusted", async () => {
    useStudio.setState({ root: { path: ROOT, name: "shop", trusted: false }, activePath: "a.ts" });
    const view = edit("a.ts", "x");
    await goToDefinition(view, "a.ts", 0);
    expect(started).toEqual([]);
    expect(useNotifications.getState().items.at(-1)?.description).toContain("Trust this folder");
  });
});

/** The real programs, where they are installed: LSP_BIN=<folder with them> pnpm test. */
describe.skipIf(!process.env.LSP_BIN)("with real servers", () => {
  it.each([
    ["typescript", "typescript-language-server", "a.ts", "import { sum } from './b';\nconst wrong: string = sum(1, 2);\nexport { wrong };\n", "b.ts", "export function sum(a: number, b: number) {\n  return a + b;\n}\n"],
    ["python", "pyright-langserver", "a.py", "from b import sum2\nwrong: str = sum2(1, 2)\n", "b.py", "def sum2(a: int, b: int) -> int:\n    return a + b\n"],
  ])("%s finds an error, a definition, the uses, and renames", async (id, program, a, textA, b, textB) => {
    const cwd = mkdtempSync(join(tmpdir(), "pexveth-lsp-"));
    writeFileSync(join(cwd, "tsconfig.json"), '{"compilerOptions":{"strict":true}}');
    for (const [p, t] of [[a, textA], [b, textB]] as const) {
      writeFileSync(join(cwd, p), t);
      disk.set(p, readFileSync(join(cwd, p), "utf8"));
    }
    real = { command: join(process.env.LSP_BIN!, program), args: ["--stdio"], cwd };
    installed = [id];
    useStudio.setState({ root: { path: cwd, name: "x", trusted: true } });
    await useStudio.getState().openFile(a);
    const pos = textA.lastIndexOf("sum") + 1;
    const view = edit(a, textA, pos);
    await waitFor(() => expect(useCode.getState().problems[a]?.some((p) => p.severity === "error" && /assign/i.test(p.message))).toBe(true), { timeout: 30_000 });
    await goToDefinition(view, a, pos);
    expect(useStudio.getState().reveal).toEqual({ path: b, line: 1 });
    await findUses(view, a, pos);
    expect(new Set(useCode.getState().uses!.places.map((p) => p.path))).toEqual(new Set([a, b]));
    const { rename } = await import("./intelligence");
    expect((await rename(a, { line: 1, character: pos - textA.indexOf("\n") - 1 }, "total")).files).toBe(2);
    expect(useStudio.getState().tabs.find((t) => t.path === b)!.content).toContain("total(a");
    enterFolder(null);
    rmSync(cwd, { recursive: true, force: true });
  }, 60_000);

  it("typescript adds a missing import, tidies imports, and formats", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "pexveth-lsp-"));
    const files = { "tsconfig.json": '{"compilerOptions":{"strict":true}}', "b.ts": "export function sum(a: number, b: number) {\n  return a + b;\n}\nexport const other = 1;\n", "c.ts": 'import { other } from "./b";\nconst x   =   sum(1,2);\nconsole.log(x);\n' };
    for (const [p, t] of Object.entries(files)) {
      writeFileSync(join(cwd, p), t);
      disk.set(p, t);
    }
    real = { command: join(process.env.LSP_BIN!, "typescript-language-server"), args: ["--stdio"], cwd };
    useStudio.setState({ root: { path: cwd, name: "x", trusted: true } });
    await useStudio.getState().openFile("c.ts");
    const text = () => useStudio.getState().tabs[0]!.content;
    const view = edit("c.ts", files["c.ts"], files["c.ts"].indexOf("const"));
    await waitFor(() => expect(useCode.getState().problems["c.ts"]?.some((p) => /sum/.test(p.message))).toBe(true), { timeout: 30_000 });
    await format(view, "c.ts");
    expect(view.state.doc.toString()).toContain("const x = sum(1, 2);");
    act(() => useStudio.getState().setContent("c.ts", view.state.doc.toString()));
    await waitFor(() => expect(useCode.getState().problems["c.ts"]?.some((p) => /sum/.test(p.message))).toBe(true), { timeout: 10_000 });
    await askFixes(view, "c.ts", view.state.doc.toString().indexOf("const"));
    const { actions } = useFixes.getState().open!;
    await applyAction("c.ts", actions.find((a) => /import/i.test(a.title))!);
    expect(text()).toContain("import { other, sum }");
    enterFolder(null);
    rmSync(cwd, { recursive: true, force: true });
  }, 60_000);
});
