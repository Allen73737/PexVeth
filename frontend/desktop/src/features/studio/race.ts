/**
 * Coding agents side by side (D-040): each works on the same task in its own copy of the project, so
 * their changes can be compared and only the chosen one merged. Runs live outside React, so switching
 * panels doesn't stop them.
 */
import { create } from "zustand";
import { useChat } from "../chat/store";
import { addWorktree, errorMessage, indexFiles, killProcess, listWorktrees, onProcessEvents, readFile, spawnProcess, writeFile } from "./native";
import { parseReply, safeRelativePath } from "./proposals";
import { ask } from "./review";
import { openTerminal, type TerminalTool } from "./terminals";

export type Contender = { kind: "tool"; tool: TerminalTool } | { kind: "model"; ref: string; name: string };

export interface Runner {
  root: string;
  path: string;
  /** Shown name: the tool or model, or the folder name for a copy left from before a restart. */
  name: string;
  task: string;
  state: "starting" | "working" | "testing" | "done" | "failed" | "stopped" | "terminal";
  /** What it is doing, or how it ended. */
  note: string;
  tests: "passed" | "failed" | null;
  /** The tail of the last test run. */
  output: string;
  files: number;
  /** The GitHub issue it is about. */
  issue?: { number: number; title: string };
  /** The pull request made from it. */
  pr?: { number: number; url: string };
}

export const useRace = create<{ runners: Runner[] }>()(() => ({ runners: [] }));
export const patch = (path: string, p: Partial<Runner>) => useRace.setState((s) => ({ runners: s.runners.map((r) => (r.path === path ? { ...r, ...p } : r)) }));
const stops = new Map<string, AbortController>();

const MAX_INDEX = 1_500;
const MAX_PICKED = 12;
const MAX_CONTEXT_CHARS = 80_000;
const MAX_REPAIRS = 2;
const TEST_TIMEOUT_MS = 5 * 60_000;

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30) || "agent";

/** Brings in copies left from before a restart, and refreshes how many files each has changed. */
export async function refreshRace(root: string): Promise<void> {
  const trees = await listWorktrees(root);
  useRace.setState((s) => {
    const others = s.runners.filter((r) => r.root !== root);
    const mine = trees.map((t): Runner => {
      const known = s.runners.find((r) => r.path === t.path);
      return known ? { ...known, files: t.files } : { root, path: t.path, name: t.name, task: "", state: "done", note: "From an earlier session", tests: null, output: "", files: t.files };
    });
    return { runners: [...others, ...mine] };
  });
}

/** Starts every contender on the same task. One that can't start doesn't stop the others. */
export async function startRace(root: string, task: string, contenders: Contender[], testCommand: string | null, issue?: Runner["issue"]): Promise<string[]> {
  const problems: string[] = [];
  const stamp = Date.now().toString(36).slice(-5);
  for (const [i, c] of contenders.entries()) {
    const name = c.kind === "tool" ? c.tool.name : c.name;
    try {
      // One after another: Git locks the repository while it makes a copy.
      const copy = await addWorktree(root, `${slugOf(name)}-${stamp}${i}`);
      useRace.setState((s) => ({ runners: [...s.runners, { root, path: copy.path, name, task, state: "starting", note: "", tests: null, output: "", files: 0, ...(issue ? { issue } : {}) }] }));
      if (c.kind === "tool") {
        const id = await openTerminal(copy, c.tool, task);
        patch(copy.path, id === null ? { state: "failed", note: "The tool didn't start." } : { state: "terminal", note: "In the terminal. The task is typed in; press Enter there to start." });
      } else void runModel(root, copy.path, c.ref, task, testCommand);
    } catch (err) {
      problems.push(`${name}: ${errorMessage(err)}`);
    }
  }
  return problems;
}

export function stopRunner(path: string): void {
  stops.get(path)?.abort();
}

export function forgetRunner(path: string): void {
  stopRunner(path);
  useRace.setState((s) => ({ runners: s.runners.filter((r) => r.path !== path) }));
}

const PICK_PROMPT = `You are about to change a project. From its list of files, choose the ones you must read to do the task well: the files to change, and those they depend on. Answer with a JSON array of at most ${MAX_PICKED} paths from the list, and nothing else.`;

const WORK_PROMPT = `You are a senior engineer completing a task in a project. Make the smallest set of changes that fully does it, following the project's own style. Add or update tests when the project has them.
For each file you change or create, give its complete new contents in a fenced block whose info string is pexveth-file path=<relative path>, like:
\`\`\`pexveth-file path=src/app.ts
...whole file...
\`\`\`
Before the blocks, say in a few sentences what you did. Only rewrite existing files you were shown. Don't propose commands.`;

/** A list of paths out of a model's answer, keeping only those that really exist. */
export function parsePicked(answer: string, all: Set<string>): string[] {
  const json = answer.slice(answer.indexOf("["), answer.lastIndexOf("]") + 1);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    raw = answer.split(/[\n,]/).map((l) => l.replace(/^[\s\-*"'`]+|[\s"'`]+$/g, ""));
  }
  const paths = Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
  return [...new Set(paths.map((p) => safeRelativePath(p)).filter((p): p is string => p !== null && all.has(p)))].slice(0, MAX_PICKED);
}

async function readAll(dir: string, paths: Iterable<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let size = 0;
  for (const p of paths) {
    const f = await readFile(dir, p).catch(() => null);
    if (!f || f.binary || size + f.content.length > MAX_CONTEXT_CHARS) continue;
    size += f.content.length;
    out.set(p, f.content);
  }
  return out;
}

async function runModel(root: string, dir: string, ref: string, task: string, testCommand: string | null): Promise<void> {
  const controller = new AbortController();
  const { signal } = controller;
  stops.set(dir, controller);
  const options = { model: ref, allowPaid: useChat.getState().allowPaid, signal };
  try {
    patch(dir, { state: "working", note: "Finding the files it needs" });
    const index = (await indexFiles(dir)).slice(0, MAX_INDEX);
    const picked = parsePicked(await ask(PICK_PROMPT, `Task: ${task}\n\nFiles:\n${index.join("\n")}`, options), new Set(index));
    const shown = await readAll(dir, picked);
    let trouble = "";
    for (let attempt = 0; ; attempt++) {
      patch(dir, { state: "working", note: attempt ? `Fixing what failed (${attempt} of ${MAX_REPAIRS})` : "Writing the change" });
      const files = [...shown].map(([p, c]) => `\`\`\`${p}\n${c}\n\`\`\``).join("\n");
      const answer = await ask(WORK_PROMPT, `Task: ${task}\n\nThe project's files:\n${index.join("\n")}\n\nContents of the files you may rewrite:\n${files || "(none; you may only create new files)"}${trouble}`, options);
      const known = new Set(index);
      const written: string[] = [];
      for (const part of parseReply(answer)) {
        if (part.kind !== "proposal" || !part.complete || part.proposal.kind !== "file") continue;
        const { path, content } = part.proposal;
        // An existing file it was never shown would be written blind, losing what was in it.
        if (known.has(path) && !shown.has(path)) continue;
        signal.throwIfAborted();
        await writeFile(dir, path, content, null);
        shown.set(path, content);
        written.push(path);
      }
      if (!written.length) throw new Error("The model didn't propose any change.");
      await refreshRace(root);
      const said = parseReply(answer).flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("").trim().slice(0, 600);
      if (!testCommand) return patch(dir, { state: "done", note: said || "Finished" });
      patch(dir, { state: "testing", note: `Running ${testCommand}` });
      const result = await runCommand(dir, testCommand, signal);
      patch(dir, { tests: result.code === 0 ? "passed" : "failed", output: result.output.slice(-4_000) });
      if (result.code === 0 || attempt >= MAX_REPAIRS) return patch(dir, { state: "done", note: said || "Finished" });
      trouble = `\n\nYour last change is already in the files above, but \`${testCommand}\` failed. The end of its output:\n\`\`\`\n${result.output.slice(-6_000)}\n\`\`\`\nFix it.`;
    }
  } catch (err) {
    patch(dir, signal.aborted ? { state: "stopped", note: "Stopped" } : { state: "failed", note: errorMessage(err) });
  } finally {
    if (stops.get(dir) === controller) stops.delete(dir);
  }
}

/** Runs one command in a copy, or in `inside` it, and collects its output. */
export async function runCommand(dir: string, command: string, signal: AbortSignal, inside = "", keep = 50_000): Promise<{ code: number | null; output: string; stdout: string }> {
  // Listening starts first, because a quick command can end before its id arrives.
  const out = new Map<number, string>();
  const main = new Map<number, string>();
  const ended = new Map<number, number | null>();
  let id: number | null = null;
  let finish: () => void = () => {};
  const over = new Promise<void>((r) => (finish = r));
  const off = await onProcessEvents(
    (e) => {
      out.set(e.id, ((out.get(e.id) ?? "") + e.data).slice(-keep));
      if (e.stream === "stdout") main.set(e.id, ((main.get(e.id) ?? "") + e.data).slice(-keep));
    },
    (e) => {
      ended.set(e.id, e.code);
      if (e.id === id) finish();
    },
  );
  const timeout = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const either = AbortSignal.any([signal, timeout]);
  try {
    signal.throwIfAborted();
    id = await spawnProcess(dir, command, inside);
    if (ended.has(id)) finish();
    const kill = () => {
      void killProcess(id!);
      finish();
    };
    if (either.aborted) kill();
    else either.addEventListener("abort", kill, { once: true });
    await over;
    signal.throwIfAborted();
    return { code: timeout.aborted ? null : (ended.get(id) ?? null), output: `${out.get(id) ?? ""}${timeout.aborted ? "\n[Stopped after 5 minutes]" : ""}`, stdout: main.get(id) ?? "" };
  } finally {
    off();
  }
}
