import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { forEachDiagnostic, setDiagnostics } from "@codemirror/lint";
import { EditorSelection, EditorState, type Extension, type Text } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { create } from "zustand";
import { notify } from "../../stores/notifications";
import { sendPrompt } from "./agent";
import { applyEdits, clientFor, editsOf, placesOf, plainHelp, serverFor, useCode, type Action, type Edit, type LanguageClient, type Position, type Problem, type Range, type TextEdit } from "./lsp";
import { errorMessage } from "./native";
import { useStudio } from "./store";

const positionAt = (doc: Text, offset: number): Position => {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
};
/** Kept inside the text, which may have been shortened since the server read it. */
const offsetAt = (doc: Text, p: Position): number => {
  if (p.line >= doc.lines) return doc.length;
  const line = doc.line(p.line + 1);
  return Math.min(line.from + p.character, line.to);
};
const MAX_FILES = 100;
/** Completion kinds the editor has a picture for, by the protocol's numbers. */
const KINDS: Record<number, string> = { 2: "method", 3: "function", 4: "function", 5: "property", 6: "variable", 7: "class", 8: "interface", 9: "namespace", 10: "property", 13: "enum", 14: "keyword", 21: "constant", 22: "class", 25: "type" };

/** A rename the user has yet to give the new name for. */
export const useRename = create<{ asking: { path: string; position: Position; name: string } | null }>()(() => ({ asking: null }));

const folder = () => {
  const root = useStudio.getState().root;
  return root?.trusted ? root.path : null;
};
async function client(path: string): Promise<LanguageClient | null> {
  const root = folder();
  return root ? clientFor(root, path) : null;
}
/** The server, or a reason shown to the user, who pressed a key and should see something happen. */
async function wanted(path: string, what: Parameters<LanguageClient["can"]>[0]): Promise<LanguageClient | null> {
  const c = await client(path);
  if (c?.can(what)) return c;
  const server = serverFor(path);
  notify({
    tone: "info",
    title: "That isn't available here",
    description: !folder() ? "Trust this folder first; code intelligence runs a program in it." : !server ? "PexVeth has no code intelligence for this kind of file." : c ? `The ${server.name} server can't do that.` : `${server.name} needs its language server. See Code at the bottom.`,
  });
  return null;
}
const failed = (err: unknown) => notify({ tone: "error", title: "Couldn't look that up", description: errorMessage(err) });

const wordAt = (view: EditorView, pos: number) => {
  const w = view.state.wordAt(pos);
  return w ? view.state.sliceDoc(w.from, w.to) : "";
};

export async function goToDefinition(view: EditorView, path: string, pos: number): Promise<void> {
  const c = await wanted(path, "definition");
  if (!c) return;
  try {
    const [place] = placesOf(c.root, await c.at("definition", path, positionAt(view.state.doc, pos)));
    if (!place) return void notify({ tone: "info", title: "No definition found" });
    if (place.path === null) return void notify({ tone: "info", title: "It is defined outside this folder", description: decodeURIComponent(place.uri.replace(/^file:\/\/\/?/, "")) });
    if (place.path === path) {
      const at = offsetAt(view.state.doc, place.range.start);
      view.dispatch({ selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: "center" }) });
    } else await useStudio.getState().openFile(place.path, place.range.start.line + 1);
  } catch (err) {
    failed(err);
  }
}

export async function findUses(view: EditorView, path: string, pos: number): Promise<void> {
  const c = await wanted(path, "references");
  if (!c) return;
  try {
    const places = placesOf(c.root, await c.at("references", path, positionAt(view.state.doc, pos), { context: { includeDeclaration: true } }));
    useCode.setState({ uses: { name: wordAt(view, pos), places } });
  } catch (err) {
    failed(err);
  }
}

async function askRename(view: EditorView, path: string, pos: number): Promise<void> {
  const name = wordAt(view, pos);
  if (name && (await wanted(path, "rename"))) useRename.setState({ asking: { path, position: positionAt(view.state.doc, pos), name } });
}

/** Renames in the editor only: every changed file is opened with unsaved changes, for the user to look at and save. */
export async function rename(path: string, position: Position, newName: string): Promise<{ files: number; places: number }> {
  const c = await client(path);
  if (!c) throw new Error("The language server has stopped.");
  return changeTabs(path, editsOf(c.root, await c.at("rename", path, position, { newName })));
}

/** Changes files in the editor only, all or none, and leaves `path` in front. */
async function changeTabs(path: string, edits: Map<string, TextEdit[]> | null): Promise<{ files: number; places: number }> {
  if (edits === null) throw new Error("This would also change something outside this folder, or make or move files, so nothing was changed.");
  if (!edits.size) throw new Error("There is nothing to change here.");
  if (edits.size > MAX_FILES) throw new Error(`This would change ${edits.size} files. PexVeth changes at most ${MAX_FILES} at once.`);
  const studio = useStudio.getState();
  for (const file of edits.keys()) await studio.openFile(file);
  const tabs = new Map(useStudio.getState().tabs.map((t) => [t.path, t]));
  const unread = [...edits.keys()].find((f) => tabs.get(f)?.status !== "ready");
  studio.setActive(path);
  if (unread) throw new Error(`${unread} couldn't be opened, so nothing was changed.`);
  let places = 0;
  for (const [file, list] of edits) {
    studio.setContent(file, applyEdits(tabs.get(file)!.content, list));
    places += list.length;
  }
  return { files: edits.size, places };
}

// ------------------------------------------------------------------ fixes and formatting

interface Fixes {
  path: string;
  line: number;
  messages: string[];
  actions: Action[];
}
/** What can be done about the place the user asked about. */
export const useFixes = create<{ open: Fixes | null }>()(() => ({ open: null }));

export async function askFixes(view: EditorView, path: string, pos: number): Promise<void> {
  const { doc } = view.state;
  const { from, to } = view.state.selection.main;
  const range = pos >= from && pos <= to ? { start: positionAt(doc, from), end: positionAt(doc, to) } : { start: positionAt(doc, pos), end: positionAt(doc, pos) };
  const line = positionAt(doc, pos).line;
  // Taken from the editor, which moves them along while the user types.
  const here: Problem[] = [];
  forEachDiagnostic(view.state, (d, a, b) => {
    const range = { start: positionAt(doc, a), end: positionAt(doc, b) };
    if (range.start.line <= line && range.end.line >= line) here.push({ range, severity: d.severity as Problem["severity"], message: d.message, raw: { ...(d as typeof d & { raw?: object }).raw, range } });
  });
  // With problems on the line, fixes for them don't need the cursor to be exactly there.
  const c = here.length ? await client(path) : await wanted(path, "codeAction");
  if (!c) return;
  try {
    const ask = (r: Range) => c.at<Action[]>("codeAction", path, r.start, { range: r, context: { diagnostics: here.flatMap((p) => p.raw ?? []) } });
    const at = here.find((p) => p.severity === "error") ?? here[0];
    const found = c.can("codeAction") ? ((await ask(at && from === to ? at.range : range)) ?? []) : [];
    const rank = (a: Action) => (a.kind?.startsWith("quickfix") ? 0 : a.kind?.startsWith("refactor") ? 1 : 2);
    const actions = found.filter((a) => !a.disabled).sort((a, b) => rank(a) - rank(b));
    if (!actions.length && !here.length) return void notify({ tone: "info", title: "Nothing to suggest here" });
    useFixes.setState({ open: { path, line: line + 1, messages: here.map((p) => p.message), actions } });
  } catch (err) {
    failed(err);
  }
}

/** Does it in the editor, unsaved. Returns how many files changed. */
export async function applyAction(path: string, chosen: Action): Promise<number> {
  const c = await client(path);
  if (!c) throw new Error("The language server has stopped.");
  const action = await c.resolve(chosen);
  let files = 0;
  const apply = async (edit: Edit) => {
    files += (await changeTabs(path, editsOf(c.root, edit))).files;
  };
  if (action.edit) await apply(action.edit);
  // With an edit, the command is only an afterword.
  else if (typeof action.command === "string") await c.execute({ command: action.command, arguments: action.arguments }, apply);
  else if (action.command) await c.execute(action.command, apply);
  if (!files) throw new Error("That changed nothing.");
  return files;
}

/** Hands problems to Studio's assistant, which works within what the user allows it. */
export function fixWithAssistant(problems: { path: string; line: number; message: string }[]): void {
  useStudio.getState().setAssistantOpen(true);
  void sendPrompt(`Fix ${problems.length === 1 ? "this problem" : "these problems"} the code checker found:\n${problems.map((p) => `- ${p.path}:${p.line}: ${p.message}`).join("\n")}`);
}

/** Tidies the file the way its language's server does, keeping the file's own indentation. */
export async function format(view: EditorView, path: string): Promise<void> {
  const c = await wanted(path, "documentFormatting");
  if (!c) return;
  const before = view.state.doc;
  const text = before.toString();
  const indent = /^(\t| {2,8})\S/m.exec(text)?.[1] ?? "  ";
  try {
    const edits = await c.at<TextEdit[]>("formatting", path, { line: 0, character: 0 }, { options: { tabSize: indent === "\t" ? 4 : Math.min(indent.length, 4), insertSpaces: indent !== "\t", trimTrailingWhitespace: true } });
    if (view.state.doc !== before) return; // Typed meanwhile: its answer is about the older text.
    if (!edits?.length) return void notify({ tone: "info", title: "Already tidy" });
    view.dispatch({ changes: edits.map((e) => ({ from: offsetAt(before, e.range.start), to: offsetAt(before, e.range.end), insert: e.newText })), userEvent: "input.format" });
  } catch (err) {
    failed(err);
  }
}

interface Item {
  label: string;
  kind?: number;
  detail?: string;
  insertText?: string;
  textEdit?: { newText: string; range?: Range };
}
async function complete(path: string, context: CompletionContext): Promise<CompletionResult | null> {
  const c = await client(path);
  if (!c?.can("completion")) return null;
  const word = context.matchBefore(/[\w$]+/);
  const before = context.state.sliceDoc(context.pos - 1, context.pos);
  if (!context.explicit && !word && !c.triggers.includes(before)) return null;
  const answer = await c.at<Item[] | { items: Item[]; isIncomplete?: boolean }>("completion", path, positionAt(context.state.doc, context.pos)).catch(() => null);
  if (!answer || context.aborted) return null;
  const items = Array.isArray(answer) ? answer : answer.items;
  if (!items.length) return null;
  const from = word?.from ?? context.pos;
  return {
    from,
    options: items.slice(0, 500).map((i, n): Completion => {
      const text = i.textEdit?.newText ?? i.insertText ?? i.label;
      const start = i.textEdit?.range ? offsetAt(context.state.doc, i.textEdit.range.start) : from;
      return {
        label: i.label,
        boost: Math.max(-50, 50 - n / 5),
        ...(i.detail ? { detail: i.detail.slice(0, 60) } : {}),
        ...(KINDS[i.kind ?? 0] ? { type: KINDS[i.kind!]! } : {}),
        apply: (view, _c, _from, to) => view.dispatch({ changes: { from: start, to, insert: text }, selection: { anchor: start + text.length }, userEvent: "input.complete" }),
      };
    }),
    ...(Array.isArray(answer) || !answer.isIncomplete ? { validFor: /^[\w$]*$/ } : {}),
  };
}

const follow = (path: string) =>
  ViewPlugin.fromClass(
    class {
      private server: LanguageClient | null = null;
      private gone = false;
      private readonly stops: (() => void)[];
      constructor(private readonly view: EditorView) {
        const saved = (s: { tabs: { path: string; modifiedMs: number | null }[] }) => s.tabs.find((t) => t.path === path)?.modifiedMs;
        const stopSaves = useStudio.subscribe((s, was) => saved(s) !== saved(was) && this.server?.saved(path));
        const stopCode = useCode.subscribe((s, was) => {
          if (s.problems[path] !== was.problems[path]) this.show();
          // The user pressed "look again" for this language.
          const id = serverFor(path)?.id ?? "";
          if (s.retries[id] !== was.retries[id]) void this.connect();
        });
        this.stops = [stopSaves, stopCode];
        void this.connect();
      }
      private async connect() {
        const c = await client(path);
        if (this.gone || !c) return;
        this.server = c;
        await c.open(path, this.view.state.doc.toString()).catch(() => {});
        if (this.gone) c.close(path);
      }
      private show() {
        const { doc } = this.view.state;
        const list = (useCode.getState().problems[path] ?? []).map((p) => {
          const from = offsetAt(doc, p.range.start);
          return { from, to: Math.max(from, offsetAt(doc, p.range.end)), severity: p.severity, message: p.message, raw: p.raw, actions: [{ name: "Fix…", apply: (view: EditorView, at: number) => void askFixes(view, path, at) }] };
        });
        this.view.dispatch(setDiagnostics(this.view.state, list));
      }
      update(u: ViewUpdate) {
        if (u.docChanged) this.server?.change(path, u.state.doc.toString());
      }
      destroy() {
        this.gone = true;
        for (const stop of this.stops) stop();
        this.server?.close(path);
      }
    },
  );

/** Live errors, help, completion, fixes, formatting, F12, Shift+F12 and F2 for one file. Does nothing where there is no server. */
export function intelligence(path: string): Extension {
  if (!serverFor(path)) return [];
  const at = (act: (view: EditorView, path: string, pos: number) => Promise<void>) => (view: EditorView) => (void act(view, path, view.state.selection.main.head), true);
  // The same function every time: the editor tells its sources apart by it.
  const words = [{ autocomplete: (c: CompletionContext) => complete(path, c) }];
  return [
    follow(path),
    EditorState.languageData.of(() => words),
    hoverTooltip(async (view, pos, side) => {
      const c = await client(path);
      if (!c?.can("hover")) return null;
      const answer = await c.at<{ contents: unknown }>("hover", path, positionAt(view.state.doc, pos)).catch(() => null);
      const text = answer ? plainHelp(answer.contents) : "";
      if (!text) return null;
      return {
        pos,
        above: true,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-help";
          dom.textContent = text;
          return { dom };
        },
        side,
      };
    }),
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        if (!(e.ctrlKey || e.metaKey) || e.button !== 0 || e.altKey) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null) return false;
        e.preventDefault();
        void goToDefinition(view, path, pos);
        return true;
      },
    }),
    keymap.of([
      { key: "F12", preventDefault: true, run: at(goToDefinition) },
      { key: "Shift-F12", preventDefault: true, run: at(findUses) },
      { key: "Mod-.", preventDefault: true, run: at(askFixes) },
      { key: "Shift-Alt-f", preventDefault: true, run: at(format) },
      { key: "F2", preventDefault: true, run: at(askRename) },
    ]),
  ];
}
