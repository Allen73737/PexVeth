/**
 * Talks to language servers (D-051): programs such as rust-analyzer that understand one language.
 * One server serves one language in the open folder. It starts with the first file that needs it.
 */
import { create } from "zustand";
import { errorMessage, lspInstalled, lspSend, lspStart, lspStop, lspStopAll, onLsp } from "./native";
import { joinRoot } from "./store";

export interface Position {
  /** From 0, as servers count. */
  line: number;
  /** In UTF-16 units, as JavaScript strings count. */
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface Problem {
  range: Range;
  severity: "error" | "warning" | "info";
  message: string;
  /** As the server sent it, to ask for fixes with. */
  raw?: object;
}
export interface Place {
  /** Relative to the folder, or null when it is outside it. */
  path: string | null;
  uri: string;
  range: Range;
}
export interface TextEdit {
  range: Range;
  newText: string;
}

interface ServerInfo {
  id: string;
  name: string;
  files: RegExp;
  language: (path: string) => string;
  install: string;
  options?: object;
}
export const SERVERS: ServerInfo[] = [
  {
    id: "typescript",
    name: "TypeScript and JavaScript",
    files: /\.[cm]?[jt]sx?$/i,
    language: (p) => (/x$/i.test(p) ? (/\.t/i.test(p) ? "typescriptreact" : "javascriptreact") : /\.[cm]?t/i.test(p) ? "typescript" : "javascript"),
    install: "npm install -g typescript-language-server typescript",
    // Otherwise renaming something imported only gives it another name in that one file.
    options: { preferences: { providePrefixAndSuffixTextForRename: false } },
  },
  { id: "python", name: "Python", files: /\.pyi?$/i, language: () => "python", install: "npm install -g pyright" },
  { id: "rust", name: "Rust", files: /\.rs$/i, language: () => "rust", install: "rustup component add rust-analyzer" },
  { id: "go", name: "Go", files: /\.go$/i, language: () => "go", install: "go install golang.org/x/tools/gopls@latest" },
  { id: "c", name: "C and C++", files: /\.(c|h|cc|cpp|cxx|hh|hpp|hxx)$/i, language: (p) => (/\.c$/i.test(p) ? "c" : "cpp"), install: "winget install LLVM.LLVM" },
];
export const serverFor = (path: string) => SERVERS.find((s) => s.files.test(path)) ?? null;

export type ServerState = "missing" | "starting" | "ready" | "failed";
interface CodeState {
  /** By server id, for the open folder. */
  servers: Record<string, { state: ServerState; note?: string }>;
  /** By file path. */
  problems: Record<string, Problem[]>;
  /** What the last "find uses" found. */
  uses: { name: string; places: Place[] } | null;
  /** Counts how often the user asked to look for a server again, so open files join it. */
  retries: Record<string, number>;
}
export const useCode = create<CodeState>()(() => ({ servers: {}, problems: {}, uses: null, retries: {} }));

// ------------------------------------------------------------------ addresses

export function toUri(root: string, path: string): string {
  const full = joinRoot(root, path).replace(/\\/g, "/");
  const parts = full.split("/").map(encodeURIComponent);
  if (full.startsWith("//")) return `file:${parts.join("/")}`;
  return `file://${full.startsWith("/") ? "" : "/"}${parts.join("/")}`;
}

/** The path inside the folder, or null. Windows drives come back in either case, plain or as %3A. */
export function fromUri(root: string, uri: string): string | null {
  const windows = /^[a-z]:|^\\\\/i.test(root);
  const plain = (u: string) => {
    try {
      const p = decodeURIComponent(u);
      return windows ? p.toLowerCase() : p;
    } catch {
      return u;
    }
  };
  const base = `${toUri(root, "").replace(/\/+$/, "")}/`;
  if (!plain(uri).startsWith(plain(base))) return null;
  return decodeURIComponent(uri).slice(decodeURIComponent(base).length);
}

// ------------------------------------------------------------------ one server

type Reply = { resolve: (v: unknown) => void; reject: (e: Error) => void };
const REQUEST_MS = 15_000;
/** Typing is sent in bursts, but always before anything is asked. */
const CHANGE_MS = 250;
const SEVERITY = ["error", "error", "warning", "info", "info"] as const;

export class LanguageClient {
  private id: number | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, Reply>();
  private readonly files = new Map<string, { version: number; text: string; sent: string; timer?: ReturnType<typeof setTimeout> }>();
  /** Messages go one after another: each crosses to the desktop app on its own and could overtake. */
  private sending: Promise<unknown> = Promise.resolve();
  private capabilities: Record<string, unknown> = {};
  readonly ready: Promise<void>;
  dead = false;
  private applying: ((edit: Edit) => Promise<boolean>) | null = null;

  constructor(
    readonly root: string,
    readonly server: ServerInfo,
  ) {
    this.ready = this.start();
    this.ready.catch(() => {});
  }

  private async start(): Promise<void> {
    this.show("starting");
    try {
      this.id = await lspStart(this.root, this.server.id);
      if (this.dead) throw new Error("Closed");
      clients.set(this.id, this);
      for (const e of early.filter((x) => x.id === this.id)) this.receive(e.message);
      early = [];
      const uri = toUri(this.root, "").replace(/(?<!:)\/$/, "");
      const { capabilities } = (await this.ask("initialize", {
        processId: null,
        clientInfo: { name: "PexVeth" },
        ...(this.server.options ? { initializationOptions: this.server.options } : {}),
        rootUri: uri,
        workspaceFolders: [{ uri, name: "project" }],
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          workspace: { workspaceFolders: true, configuration: true, workspaceEdit: { documentChanges: true } },
          textDocument: {
            synchronization: { didSave: true },
            publishDiagnostics: {},
            hover: { contentFormat: ["markdown", "plaintext"] },
            definition: { linkSupport: true },
            references: {},
            rename: {},
            formatting: {},
            codeAction: {
              codeActionLiteralSupport: { codeActionKind: { valueSet: ["quickfix", "refactor", "source"] } },
              dataSupport: true,
              resolveSupport: { properties: ["edit"] },
            },
            completion: { completionItem: { snippetSupport: false, insertReplaceSupport: false, documentationFormat: ["plaintext"] } },
          },
        },
      }, 60_000)) as { capabilities: Record<string, unknown> };
      this.capabilities = capabilities;
      this.tell("initialized", {});
      this.show("ready");
    } catch (err) {
      if (!this.dead) this.show("failed", errorMessage(err));
      this.stop();
      throw err;
    }
  }

  can(what: "hover" | "definition" | "references" | "rename" | "completion" | "codeAction" | "documentFormatting"): boolean {
    return !this.dead && !!this.capabilities[`${what}Provider`];
  }
  get triggers(): string[] {
    return ((this.capabilities.completionProvider as { triggerCharacters?: string[] } | undefined)?.triggerCharacters ?? []).filter((c) => /\S/.test(c));
  }

  private show(state: ServerState, note?: string) {
    if (current !== this.root) return;
    useCode.setState((s) => ({ servers: { ...s.servers, [this.server.id]: { state, ...(note ? { note } : {}) } } }));
  }

  // files

  async open(path: string, text: string): Promise<void> {
    await this.ready;
    if (this.files.has(path)) return this.change(path, text);
    this.files.set(path, { version: 1, text, sent: text });
    this.tell("textDocument/didOpen", { textDocument: { uri: toUri(this.root, path), languageId: this.server.language(path), version: 1, text } });
  }

  change(path: string, text: string): void {
    const f = this.files.get(path);
    if (!f) return;
    f.text = text;
    clearTimeout(f.timer);
    f.timer = setTimeout(() => this.flush(path), CHANGE_MS);
  }

  private flush(path: string): void {
    const f = this.files.get(path);
    if (!f) return;
    clearTimeout(f.timer);
    if (f.text === f.sent) return;
    f.sent = f.text;
    this.tell("textDocument/didChange", { textDocument: { uri: toUri(this.root, path), version: ++f.version }, contentChanges: [{ text: f.text }] });
  }

  saved(path: string): void {
    this.flush(path);
    if (this.files.has(path)) this.tell("textDocument/didSave", { textDocument: { uri: toUri(this.root, path) } });
  }

  close(path: string): void {
    const f = this.files.get(path);
    if (!f) return;
    clearTimeout(f.timer);
    this.files.delete(path);
    this.tell("textDocument/didClose", { textDocument: { uri: toUri(this.root, path) } });
  }

  /** Asks about a place in an open file, as it is now. */
  async at<T>(method: string, path: string, position: Position, more: object = {}): Promise<T | null> {
    await this.ready;
    this.flush(path);
    return (await this.ask(`textDocument/${method}`, { textDocument: { uri: toUri(this.root, path) }, position, ...more })) as T | null;
  }

  /** The edit of an action the user chose. Some servers work it out only now. */
  async resolve(action: Action): Promise<Action> {
    const lazy = !action.edit && typeof action.command !== "string" && (this.capabilities.codeActionProvider as { resolveProvider?: boolean }).resolveProvider;
    return lazy ? ((await this.ask("codeAction/resolve", action)) as Action) : action;
  }

  /** Carries out a server's own command. Only while it runs may the server change files, through `apply`. */
  async execute(command: { command: string; arguments?: unknown[] }, apply: (edit: Edit) => Promise<void>): Promise<void> {
    let failed: unknown;
    this.applying = async (edit) => {
      try {
        await apply(edit);
        return true;
      } catch (err) {
        failed = err;
        return false;
      }
    };
    try {
      await this.ask("workspace/executeCommand", { command: command.command, arguments: command.arguments ?? [] });
    } catch (err) {
      failed ??= err;
    } finally {
      this.applying = null;
    }
    if (failed) throw failed;
  }

  // messages

  private post(message: object): Promise<unknown> {
    const text = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.sending = this.sending.then(() => (this.id === null || this.dead ? undefined : lspSend(this.id, text))).catch(() => {});
    return this.sending;
  }
  private tell(method: string, params: object) {
    void this.post({ method, params });
  }
  private ask(method: string, params: object, ms = REQUEST_MS): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error("The language server has stopped."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        this.tell("$/cancelRequest", { id });
        reject(new Error(`${this.server.name} took too long to answer.`));
      }, ms);
      this.waiting.set(id, { resolve: (v) => (clearTimeout(timer), resolve(v)), reject: (e) => (clearTimeout(timer), reject(e)) });
      void this.post({ id, method, params });
    });
  }

  receive(raw: string): void {
    let m: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };
    try {
      m = JSON.parse(raw) as typeof m;
    } catch {
      return;
    }
    if (m.method === undefined) {
      const w = this.waiting.get(m.id as number);
      this.waiting.delete(m.id as number);
      if (m.error) w?.reject(new Error(m.error.message));
      else w?.resolve(m.result ?? null);
    } else if (m.id !== undefined) {
      if (m.method === "workspace/applyEdit" && this.applying) {
        const { id } = m;
        void this.applying((m.params as { edit: Edit }).edit).then((applied) => this.post({ id, result: { applied } }));
        return;
      }
      // It asks us something. Settings are its own defaults, and it may not change files by itself.
      const result = m.method === "workspace/configuration" ? (m.params?.items as unknown[]).map(() => null) : m.method === "workspace/applyEdit" ? { applied: false } : null;
      void this.post({ id: m.id, result });
    } else if (m.method === "textDocument/publishDiagnostics") {
      const { uri, diagnostics } = m.params as { uri: string; diagnostics: { range: Range; severity?: number; message: string }[] };
      const path = fromUri(this.root, uri);
      if (path === null || current !== this.root) return;
      const list = diagnostics.slice(0, 500).map((d): Problem => ({ range: d.range, severity: SEVERITY[d.severity ?? 1] ?? "info", message: d.message, raw: d }));
      useCode.setState((s) => {
        const { [path]: _old, ...rest } = s.problems;
        return { problems: list.length ? { ...rest, [path]: list } : rest };
      });
    }
  }

  ended(): void {
    if (this.dead) return;
    this.show("failed", "It stopped unexpectedly.");
    this.stop();
  }

  stop(): void {
    if (this.dead) return;
    this.dead = true;
    for (const f of this.files.values()) clearTimeout(f.timer);
    for (const w of this.waiting.values()) w.reject(new Error("The language server has stopped."));
    this.waiting.clear();
    if (this.id !== null) {
      clients.delete(this.id);
      void lspStop(this.id).catch(() => {});
    }
  }
}

// ------------------------------------------------------------------ all of them

const clients = new Map<number, LanguageClient>();
let byServer = new Map<string, Promise<LanguageClient | null>>();
let current: string | null = null;
let listening: Promise<void> | null = null;
/** Messages can arrive before `lspStart` has told us which server they are from. */
let early: { id: number; message: string }[] = [];

function listen(): Promise<void> {
  listening ??= (async () => {
    await onLsp(
      (e) => {
        const c = clients.get(e.id);
        if (c) c.receive(e.message);
        else early = [...early.slice(-20), e];
      },
      (e) => clients.get(e.id)?.ended(),
    );
    await lspStopAll();
  })();
  return listening;
}

/** Ends every server of the folder that was open before. */
export function enterFolder(root: string | null): void {
  if (root === current) return;
  current = root;
  for (const c of clients.values()) c.stop();
  byServer = new Map();
  useCode.setState({ servers: {}, problems: {}, uses: null });
}

/** The server for a file, started if needed; null when there is none for it or it isn't installed. */
export function clientFor(root: string, path: string): Promise<LanguageClient | null> {
  enterFolder(root);
  const server = serverFor(path);
  if (!server) return Promise.resolve(null);
  const known = byServer.get(server.id);
  if (known) return known;
  const starting = (async () => {
    await listen();
    if (!(await lspInstalled(root)).includes(server.id)) {
      if (current === root) useCode.setState((s) => ({ servers: { ...s.servers, [server.id]: { state: "missing" } } }));
      return null;
    }
    const client = new LanguageClient(root, server);
    await client.ready;
    return client;
  })().catch(() => null);
  byServer.set(server.id, starting);
  return starting;
}

/** Looks again, after the user installed a server or one stopped. */
export function retry(id: string): void {
  byServer.delete(id);
  useCode.setState((s) => {
    const { [id]: _old, ...servers } = s.servers;
    return { servers, retries: { ...s.retries, [id]: (s.retries[id] ?? 0) + 1 } };
  });
}

// ------------------------------------------------------------------ answers

type Location = { uri: string; range: Range } | { targetUri: string; targetSelectionRange: Range };
export function placesOf(root: string, answer: Location | Location[] | null): Place[] {
  return (Array.isArray(answer) ? answer : answer ? [answer] : []).map((l) => {
    const [uri, range] = "targetUri" in l ? [l.targetUri, l.targetSelectionRange] : [l.uri, l.range];
    return { path: fromUri(root, uri), uri, range };
  });
}

/** Something a server offers to do about a place in the code. */
export interface Action {
  title: string;
  kind?: string;
  edit?: Edit;
  /** Older servers send the command itself, with its name here. */
  command?: string | { command: string; arguments?: unknown[] };
  arguments?: unknown[];
  disabled?: object;
}
export type Edit = { changes?: Record<string, TextEdit[]>; documentChanges?: ({ textDocument: { uri: string }; edits: TextEdit[] } | { kind: string })[] };
/** The edits of each file. Null if any part can't be done from here, because half a rename breaks code. */
export function editsOf(root: string, edit: Edit | null): Map<string, TextEdit[]> | null {
  const out = new Map<string, TextEdit[]>();
  const all: [string, TextEdit[]][] = edit?.documentChanges
    ? edit.documentChanges.map((d) => ("textDocument" in d ? [d.textDocument.uri, d.edits] : ["", []]))
    : Object.entries(edit?.changes ?? {});
  for (const [uri, edits] of all) {
    const path = fromUri(root, uri);
    if (path === null) return null;
    out.set(path, [...(out.get(path) ?? []), ...edits]);
  }
  return out;
}

export function offsetIn(text: string, p: Position): number {
  let at = 0;
  for (let line = 0; line < p.line; line++) {
    const next = text.indexOf("\n", at);
    if (next < 0) return text.length;
    at = next + 1;
  }
  const end = text.indexOf("\n", at);
  return Math.min(at + p.character, end < 0 ? text.length : end);
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  let out = text;
  const sorted = edits.map((e) => ({ from: offsetIn(text, e.range.start), to: offsetIn(text, e.range.end), insert: e.newText })).sort((a, b) => b.from - a.from);
  for (const e of sorted) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/** Help text without its Markdown marks, which the editor's small box doesn't draw. */
export function plainHelp(contents: unknown): string {
  const one = (c: unknown): string => (typeof c === "string" ? c : c && typeof c === "object" && "value" in c ? String((c as { value: unknown }).value) : "");
  const text = Array.isArray(contents) ? contents.map(one).join("\n") : one(contents);
  return text
    .replace(/^```.*$/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_]{2}([^*_]+)[*_]{2}/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+.!-])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 4_000);
}
