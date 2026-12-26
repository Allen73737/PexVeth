/**
 * Carries a task through (D-053): ask the model, do what it proposes as far as the user allows, tell
 * it what happened, and go on until it has nothing more to do. It lives outside the page, so a task
 * keeps going while the user is elsewhere in PexVeth.
 */
import { create } from "zustand";
import { API_PATHS, type ChatTurn } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { readEvents } from "../chat/api";
import { useChat } from "../chat/store";
import { contentOf, newId, useAssistant, type AssistantMessage } from "./assistant-store";
import { isSecretFile } from "./completion";
import { buildContext } from "./context";
import { clientFor, useCode } from "./lsp";
import { errorMessage, killProcess, listDir, readFile, searchFiles } from "./native";
import { mayEdit, mayRun } from "./permissions";
import { parseReply, systemPrompt, type Proposal } from "./proposals";
import { mentioned } from "./mentions";
import { projectContext } from "./project-context";
import { useStudio } from "./store";

const MAX_STEPS = 40;
const MAX_LOOKS = 8;
const MAX_READ_CHARS = 18_000;
const MAX_OUTPUT = 8_000;
const MAX_HISTORY = 120_000;
/** Longer than this, a command is probably a server that never ends. */
const COMMAND_MS = 5 * 60_000;

interface AgentState {
  working: boolean;
  /** What the user has to decide before it goes on. */
  waiting: string | null;
  /** Said by the user while it was working; handed over at the next step. */
  queue: string[];
  /** The replies of the latest task, to undo it as a whole. */
  replies: string[];
  /** Why it ended early, if it did. */
  note: string | null;
}
export const useAgent = create<AgentState>()(() => ({ working: false, waiting: null, queue: [], replies: [], note: null }));

let controller: AbortController | null = null;
export const stopTask = () => controller?.abort();

/** Starts a task, or tells the one that is running something more. */
export async function sendPrompt(raw: string, selection = ""): Promise<void> {
  const text = raw.trim();
  const root = useStudio.getState().root;
  if (!text || !root) return;
  if (useAgent.getState().working) return useAgent.setState((s) => ({ queue: [...s.queue, text] }));
  const mine = new AbortController();
  controller = mine;
  // Everything it does belongs to this folder.
  const off = useStudio.subscribe((s) => s.root?.path !== root.path && mine.abort());
  useAgent.setState({ working: true, waiting: null, queue: [], replies: [], note: null });
  try {
    await work(root, text, selection, mine.signal);
  } catch (err) {
    if (!mine.signal.aborted) useAgent.setState({ note: errorMessage(err) });
  } finally {
    off();
    if (controller === mine) controller = null;
    useAgent.setState({ working: false, waiting: null, queue: [] });
  }
}

async function work(root: { path: string; name: string }, text: string, selection: string, signal: AbortSignal): Promise<void> {
  const store = useAssistant.getState();
  const history: ChatTurn[] = store.messages.filter((m) => !m.error && m.content).slice(-60).map((m) => ({ role: m.role, content: m.content }));
  const say = (content: string, internal = false) => {
    store.push({ id: newId("msg"), role: "user", content, ...(internal ? { internal } : {}) });
    history.push({ role: "user", content });
  };
  /** Files the user named with @ are read for the model at once. */
  const attach = async (message: string) => {
    const paths = mentioned(message, (await projectContext(root.path)).files).slice(0, MAX_LOOKS);
    if (paths.length) say((await Promise.all(paths.map((path) => look(root.path, { kind: "read", path })))).join("\n\n"), true);
  };
  say(text);
  await attach(text);
  let last = "";
  for (let step = 0; step < MAX_STEPS; step++) {
    const { mode, autopilot, level } = useAssistant.getState();
    // Read again each time: files, rules and open tabs change while working.
    const about = await projectContext(root.path);
    const { tabs, activePath } = useStudio.getState();
    const system = `${systemPrompt(mode, root.name, autopilot, level)}\n\n${about.text}\n\n${buildContext(root.name, tabs, activePath, selection).text}`;
    if (signal.aborted) return;
    const reply: AssistantMessage = { id: newId("msg"), role: "assistant", content: "", streaming: true };
    store.push(reply);
    useAgent.setState((s) => ({ replies: [...s.replies, reply.id] }));
    const content = await answer(reply.id, [{ role: "system", content: system }, ...shorten(history)], signal);
    if (content === null || signal.aborted) return;
    history.push({ role: "assistant", content });

    const results = autopilot ? await carryOut(root.path, reply.id, content, mode === "agent", signal) : [];
    if (signal.aborted) return;
    if (results.length) {
      if (content === last) return useAgent.setState({ note: "It was repeating itself, so it stopped. Tell it what to do differently." });
      last = content;
      say(`Results:\n\n${results.join("\n\n")}`, true);
    }
    const { queue } = useAgent.getState();
    if (queue.length) {
      useAgent.setState({ queue: [] });
      for (const q of queue) {
        say(q);
        await attach(q);
      }
    } else if (!results.length) return;
  }
  useAgent.setState({ note: `It paused after ${MAX_STEPS} steps. Say “continue” to let it go on.` });
}

/** One reply, shown as it arrives. Null when it failed. */
async function answer(id: string, messages: ChatTurn[], signal: AbortSignal): Promise<string | null> {
  const { patch } = useAssistant.getState();
  const { modelRef, allowPaid } = useChat.getState();
  let content = "";
  try {
    const res = await sessionActions.fetchStream(API_PATHS.chatStream, { model: modelRef, messages, allowPaid, allowFallback: true }, signal);
    if (!res.body) throw new Error("The service returned an empty response.");
    for await (const event of readEvents(res.body)) {
      if (event.type === "route") patch(id, { model: event.model });
      else if (event.type === "delta") patch(id, { content: (content += event.text) });
      else if (event.type === "error") throw new Error(event.message);
    }
    if (!content.trim()) throw new Error("The model gave no answer.");
    return content;
  } catch (err) {
    if (!signal.aborted) patch(id, { error: errorMessage(err) });
    return null;
  } finally {
    patch(id, { streaming: false });
  }
}

/** Keeps the conversation within what models accept by shortening what is oldest and longest. */
export function shorten(history: ChatTurn[], max = MAX_HISTORY): ChatTurn[] {
  let total = history.reduce((n, m) => n + m.content.length, 0);
  return history.map((m, i) => {
    if (total <= max || i >= history.length - 4 || m.content.length <= 700) return m;
    const content = `${m.content.slice(0, 600)}\n… (older text shortened)`;
    total -= m.content.length - content.length;
    return { ...m, content };
  });
}

// ------------------------------------------------------------------ doing what a reply proposes

async function carryOut(root: string, messageId: string, content: string, changes: boolean, signal: AbortSignal): Promise<string[]> {
  const results: string[] = [];
  const edited: string[] = [];
  let looks = 0;
  for (const [i, part] of parseReply(content).entries()) {
    if (part.kind !== "proposal" || signal.aborted) continue;
    const { proposal } = part;
    const key = `${messageId}:${i}`;
    if (proposal.kind === "plan") continue;
    if (!part.complete) results.push("Your last block was cut off, so it was not carried out. Write it again, in smaller pieces.");
    else if (proposal.kind === "read" || proposal.kind === "search" || proposal.kind === "list")
      results.push(++looks > MAX_LOOKS ? `[${proposal.kind}] Not done: at most ${MAX_LOOKS} at a time.` : await look(root, proposal));
    else if (!changes) continue;
    else if (proposal.kind === "run") results.push(await command(key, proposal.command, signal));
    else {
      const [text, done] = await change(root, key, proposal, signal);
      results.push(text);
      if (done) edited.push(proposal.path);
    }
  }
  if (edited.length && !signal.aborted) {
    const found = await problemsIn(root, [...new Set(edited)]);
    if (found) results.push(found);
  }
  return results;
}

async function look(root: string, p: Extract<Proposal, { kind: "read" | "search" | "list" }>): Promise<string> {
  try {
    if (p.kind === "read") {
      if (isSecretFile(p.path)) return `[read ${p.path}] This file usually holds passwords or keys, so it is not shown. Carry on without it.`;
      const file = await readFile(root, p.path);
      if (file.binary) return `[read ${p.path}] Binary file (${file.size} bytes).`;
      const lines = file.content.split("\n");
      const from = p.lines?.[0] ?? 1;
      const body = lines.slice(from - 1, p.lines?.[1] ?? lines.length).join("\n");
      const cut = body.slice(0, MAX_READ_CHARS);
      const end = from + cut.split("\n").length - 1;
      return `[read ${p.path}, lines ${from}-${end} of ${lines.length}]\n\`\`\`\`\n${cut}\n\`\`\`\`${cut.length < body.length ? `\nCut short. Ask for lines=${end}-${lines.length} to see more.` : ""}`;
    }
    if (p.kind === "search") {
      const hits = (await searchFiles(root, p.query)).filter((h) => !isSecretFile(h.path));
      if (!hits.length) return `[search "${p.query}"] No matches found.`;
      return `[search "${p.query}"] ${hits.length} matches${hits.length > 40 ? ", the first 40" : ""}:\n${hits.slice(0, 40).map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n")}`;
    }
    const entries = await listDir(root, p.dir);
    return `[list "${p.dir || "."}"]\n${entries.slice(0, 200).map((e) => `${e.kind === "dir" ? "dir " : "file"} ${e.path}`).join("\n") || "Empty folder."}`;
  } catch (err) {
    return `[${p.kind}] ${errorMessage(err)}`;
  }
}

/** What the user decided, or null when they said something instead or stopped. */
async function decision(key: string, what: string, signal: AbortSignal) {
  const known = () => useAssistant.getState().decisions[key];
  if (known()) return known()!;
  useAgent.setState({ waiting: what });
  try {
    await until(() => !!known() || useAgent.getState().queue.length > 0, signal);
    return known() ?? null;
  } finally {
    useAgent.setState({ waiting: null });
  }
}

/** Resolves once `ready`, looked at whenever something changes, or when stopped or out of time. */
function until(ready: () => boolean, signal: AbortSignal, ms?: number): Promise<void> {
  return new Promise((resolve) => {
    const offs: (() => void)[] = [];
    const end = () => {
      offs.forEach((off) => off());
      resolve();
    };
    const check = () => (ready() || signal.aborted) && end();
    offs.push(useAssistant.subscribe(check), useAgent.subscribe(check), useStudio.subscribe(check), useCode.subscribe(check));
    signal.addEventListener("abort", end);
    offs.push(() => signal.removeEventListener("abort", end));
    if (ms !== undefined) {
      const timer = setTimeout(end, ms);
      offs.push(() => clearTimeout(timer));
    }
    check();
  });
}

async function change(root: string, key: string, p: Extract<Proposal, { kind: "file" | "edit" }>, signal: AbortSignal): Promise<[string, boolean]> {
  const name = `[change ${p.path}]`;
  const content = contentOf(p);
  // One that can't be applied has nothing to decide: the model hears why at once.
  if (typeof content === "function") {
    try {
      const file = await readFile(root, p.path);
      if (content(file.content) === file.content) return [`${name} The file already is like that.`, false];
    } catch (err) {
      return [`${name} Not applied: ${errorMessage(err)}`, false];
    }
  }
  if (signal.aborted) return ["", false];
  if (!useAssistant.getState().decisions[key] && mayEdit(useAssistant.getState().level, p.path)) {
    const failed = await useAssistant.getState().tryApply(key, p.path, content);
    return failed ? [`${name} Not applied: ${failed}`, false] : [`${name} Applied.`, true];
  }
  const d = await decision(key, `Review the change to ${p.path}`, signal);
  if (d?.state === "applied") return [`${name} The user applied it.`, true];
  return [d ? `${name} The user turned it down. Don't propose it again unless they ask.` : `${name} Not applied yet; the user has something to say first.`, false];
}

async function command(key: string, text: string, signal: AbortSignal): Promise<string> {
  const name = `[run ${text}]`;
  const { level, allowed, decisions } = useAssistant.getState();
  let runId: number | null;
  if (!decisions[key] && useStudio.getState().root?.trusted && mayRun(level, text, allowed)) runId = await runCommand(key, text);
  else {
    const d = await decision(key, `Run or skip: ${text}`, signal);
    if (d?.state !== "ran") return d ? `${name} The user skipped it.` : `${name} Not run yet; the user has something to say first.`;
    runId = d.runId;
  }
  if (runId === null) return `${name} It could not be started.`;
  const find = () => useStudio.getState().runs.find((r) => r.id === runId);
  await until(() => !find()?.running, signal, COMMAND_MS);
  const run = find();
  if (signal.aborted) {
    if (run?.running) await killProcess(runId).catch(() => {});
    return "";
  }
  if (!run) return `${name} Its output is no longer there.`;
  // eslint-disable-next-line no-control-regex
  const output = run.output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
  const shown = output.length > MAX_OUTPUT ? `… (start left out)\n${output.slice(-MAX_OUTPUT)}` : output || "(no output)";
  return `${name} ${run.running ? "Still running; output so far" : `Ended with exit code ${run.exitCode ?? "unknown"}`}:\n\`\`\`\`\n${shown}\n\`\`\`\``;
}

/** Runs a proposed command in the panel and records it. */
export async function runCommand(key: string, text: string): Promise<number | null> {
  const id = await useStudio.getState().run(text, "assistant");
  useAssistant.getState().recordRun(key, text, id !== null, undefined, id);
  return id;
}

/** Errors the project's language servers see in files that were just changed, when there are any. */
async function problemsIn(root: string, paths: string[]): Promise<string | null> {
  const never = new AbortController().signal;
  const out = await Promise.all(
    paths.slice(0, 6).map(async (path) => {
      const client = await Promise.race([clientFor(root, path), new Promise<null>((r) => setTimeout(() => r(null), 8_000))]);
      if (!client) return [];
      try {
        const shown = () => useStudio.getState().activePath === path;
        const before = useCode.getState().problems[path];
        if (!shown()) await client.open(path, (await readFile(root, path)).content);
        await until(() => useCode.getState().problems[path] !== before, never, 4_000);
        const errors = (useCode.getState().problems[path] ?? []).filter((x) => x.severity === "error");
        // The editor keeps the file it shows open.
        if (!shown()) client.close(path);
        return errors.slice(0, 10).map((e) => `${path}:${e.range.start.line + 1}: ${e.message}`);
      } catch {
        return [];
      }
    }),
  );
  const list = out.flat();
  return list.length ? `[problems] The code checker reports:\n${list.join("\n")}` : null;
}
