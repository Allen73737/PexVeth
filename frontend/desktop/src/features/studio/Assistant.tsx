import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, FileCode2, FolderOpen, Play, RotateCcw, Search, Send, Sparkles, Square, Trash2, Wrench, X } from "lucide-react";
import { API_PATHS, type ChatTurn } from "@pexveth/api-contracts";
import { Button, IconButton } from "@pexveth/shared-ui";
import { sessionActions, useSession } from "../../stores/session";
import { useLayout } from "../../stores/layout";
import { readEvents } from "../chat/api";
import { Markdown } from "../chat/Markdown";
import { ModelPicker } from "../chat/ModelPicker";
import { useChat } from "../chat/store";
import { contentOf, newId, useAssistant, type AssistantMessage, type ActivityEntry, type ChangeItem } from "./assistant-store";
import { isSecretFile } from "./completion";
import { diffLines, diffStats, withContext } from "./diff";
import { withLineEndings } from "./edits";
import { errorCode, errorMessage, gitDiff, listDir, readFile, searchFiles } from "./native";
import { ASSISTANT_MODES, parseReply, systemPrompt, type AssistantMode, type Proposal } from "./proposals";
import { projectContext, type ProjectContext } from "./project-context";
import { useStudio } from "./store";

const MAX_AUTOPILOT_TURNS = 6;
const MAX_READ_CHARS = 18_000;

const MAX_SELECTION_CONTEXT = 8_000;
const HISTORY_TURNS = 12;

export const CONTEXT_LIMITS = { active: 30_000, other: 12_000, total: 60_000 } as const;

export interface ContextResult {
  text: string;
  /** Files whose text was sent (active first). */
  included: string[];
  /** Open files left out because the budget ran out; only their names were sent. */
  omitted: string[];
}

type ContextTab = { path: string; content: string; status: string; binary: boolean };

/**
 * Builds the context from what the user has open: the active file, then other open text files,
 * within a size budget. Only files the user opened are ever sent.
 */
export function buildContext(
  projectName: string,
  tabs: ContextTab[],
  activePath: string | null,
  selection: string,
  limits: { active: number; other: number; total: number } = CONTEXT_LIMITS,
): ContextResult {
  // Keys and passwords stay here even when their file is open.
  const readable = tabs.filter((t) => t.status === "ready" && !t.binary && !isSecretFile(t.path));
  const ordered = [...readable.filter((t) => t.path === activePath), ...readable.filter((t) => t.path !== activePath)];
  const parts = [`Project: ${projectName}`];
  const included: string[] = [];
  const omitted: string[] = [];
  let used = 0;
  for (const tab of ordered) {
    const active = tab.path === activePath;
    const cap = active ? limits.active : limits.other;
    const body = tab.content.length > cap ? `${tab.content.slice(0, cap)}\n… (truncated)` : tab.content;
    if (used + body.length > limits.total && included.length > 0) {
      omitted.push(tab.path);
      continue;
    }
    used += body.length;
    included.push(tab.path);
    parts.push(`${active ? "Active file" : "Open file"}: ${tab.path}\n\`\`\`\n${body}\n\`\`\``);
  }
  const unread = tabs.filter((t) => !readable.includes(t)).map((t) => t.path);
  const named = [...omitted, ...unread];
  if (named.length) parts.push(`Also open (contents not included): ${named.slice(0, 20).join(", ")}`);
  if (selection.trim()) parts.push(`Selected text:\n\`\`\`\n${selection.slice(0, MAX_SELECTION_CONTEXT)}\n\`\`\``);
  return { text: parts.join("\n\n"), included, omitted };
}

function currentContext(selection: string): ContextResult {
  const { root, tabs, activePath } = useStudio.getState();
  return buildContext(root?.name ?? "unknown", tabs, activePath, selection);
}

async function runWorkspaceRead(rootPath: string, proposal: Extract<Proposal, { kind: "read" | "search" | "list" }>): Promise<string> {
  try {
    if (proposal.kind === "read") {
      if (isSecretFile(proposal.path)) return `[pexveth-read ${proposal.path}] This file usually holds passwords or keys, so it is not shown. Carry on without it.`;
      const file = await readFile(rootPath, proposal.path);
      if (file.binary) return `[pexveth-read ${proposal.path}] Binary file (${file.size} bytes).`;
      const body = file.content.length > MAX_READ_CHARS ? `${file.content.slice(0, MAX_READ_CHARS)}\n… (truncated)` : file.content;
      return `[pexveth-read ${proposal.path}]\n\`\`\`\n${body}\n\`\`\``;
    }
    if (proposal.kind === "search") {
      const hits = (await searchFiles(rootPath, proposal.query)).filter((h) => !isSecretFile(h.path));
      if (!hits.length) return `[pexveth-search "${proposal.query}"] No matches found.`;
      return `[pexveth-search "${proposal.query}"] (${hits.length} matches, showing up to 30):\n${hits
        .slice(0, 30)
        .map((h) => `${h.path}:${h.line}: ${h.text}`)
        .join("\n")}`;
    }
    const entries = await listDir(rootPath, proposal.dir);
    if (!entries.length) return `[pexveth-list "${proposal.dir || "."}"] Empty directory.`;
    return `[pexveth-list "${proposal.dir || "."}"]\n${entries
      .slice(0, 100)
      .map((e) => `${e.kind === "dir" ? "dir " : "file"} ${e.path}`)
      .join("\n")}`;
  } catch (err) {
    return `[${proposal.kind} error] ${errorMessage(err)}`;
  }
}

export function Assistant({ selection }: { selection: string }) {
  const status = useSession((s) => s.status);
  const root = useStudio((s) => s.root)!;
  const mode = useAssistant((s) => s.mode);
  const autopilot = useAssistant((s) => s.autopilot);
  const messages = useAssistant((s) => s.messages);
  const modelRef = useChat((s) => s.modelRef);
  const allowPaid = useChat((s) => s.allowPaid);
  const [draft, setDraft] = useState("");
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const streaming = messages.some((m) => m.streaming);
  const tabs = useStudio((s) => s.tabs);
  const activePath = useStudio((s) => s.activePath);
  const context = useMemo(() => buildContext(root.name, tabs, activePath, ""), [root.name, tabs, activePath]);

  const [project, setProject] = useState<ProjectContext>({ text: "", rules: [] });

  useEffect(() => {
    void useAssistant.getState().hydrateActivity();
  }, []);
  useEffect(() => {
    let gone = false;
    void projectContext(root.path).then((p) => !gone && setProject(p));
    return () => {
      gone = true;
    };
  }, [root.path]);
  // Newer browser engines answer with a promise, which React would take for a clean-up function.
  useEffect(() => void end.current?.scrollIntoView({ block: "end" }), [messages]);
  useEffect(() => () => abort.current?.abort(), []);

  const sendPrompt = async (promptText: string) => {
    const text = promptText.trim();
    if (!text || streaming) return;
    const store = useAssistant.getState();
    const history: ChatTurn[] = store.messages
      .filter((m) => !m.error && m.content)
      .slice(-HISTORY_TURNS)
      .map((m) => ({ role: m.role, content: m.content }));
    const userMsg: AssistantMessage = { id: newId("msg"), role: "user", content: text };
    store.push(userMsg);
    setDraft("");

    const controller = new AbortController();
    abort.current = controller;
    const loopHistory: ChatTurn[] = [...history, { role: "user", content: text }];
    const useAutopilot = mode === "agent" && autopilot;
    // Read again each time: rules and files change while working.
    const about = await projectContext(root.path);
    setProject(about);
    const maxTurns = useAutopilot ? MAX_AUTOPILOT_TURNS : 1;

    try {
      for (let turn = 0; turn < maxTurns; turn++) {
        if (controller.signal.aborted) break;
        const reply: AssistantMessage = { id: newId("msg"), role: "assistant", content: "", streaming: true };
        store.push(reply);
        const messagesOut: ChatTurn[] = [
          { role: "system", content: `${systemPrompt(mode, root.name, useAutopilot)}\n\n${about.text}\n\n${currentContext(selection).text}` },
          ...loopHistory,
        ];
        let content = "";
        let failed = false;
        try {
          const res = await sessionActions.fetchStream(API_PATHS.chatStream, { model: modelRef, messages: messagesOut, allowPaid, allowFallback: true }, controller.signal);
          if (!res.body) throw new Error("The service returned an empty response.");
          for await (const event of readEvents(res.body)) {
            if (event.type === "route") store.patch(reply.id, { model: event.model });
            else if (event.type === "delta") {
              content += event.text;
              store.patch(reply.id, { content });
            } else if (event.type === "error") {
              failed = true;
              store.patch(reply.id, { error: event.message });
            }
          }
        } catch (err) {
          failed = true;
          if (!controller.signal.aborted) store.patch(reply.id, { error: errorMessage(err) });
        } finally {
          store.patch(reply.id, { streaming: false });
        }
        if (failed || controller.signal.aborted || !useAutopilot) break;

        const readCalls = parseReply(content)
          .filter((p): p is { kind: "proposal"; proposal: Extract<Proposal, { kind: "read" | "search" | "list" }>; complete: boolean } =>
            p.kind === "proposal" && p.complete && (p.proposal.kind === "read" || p.proposal.kind === "search" || p.proposal.kind === "list"),
          )
          .slice(0, 4);
        if (readCalls.length === 0) break;

        const results = await Promise.all(readCalls.map((c) => runWorkspaceRead(root.path, c.proposal)));
        const feedback = `Workspace tool results:\n\n${results.join("\n\n")}`;
        store.push({ id: newId("msg"), role: "user", content: feedback, internal: true });
        loopHistory.push({ role: "assistant", content }, { role: "user", content: feedback });
      }
    } finally {
      abort.current = null;
    }
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    await sendPrompt(draft);
  };

  const runQuickAction = async (kind: "explain" | "diff" | "tests" | "refactor") => {
    if (streaming) return;
    if (kind === "explain") {
      await sendPrompt(selection.trim() ? "Explain this selected code step by step, including edge cases and invariants." : `Explain ${activePath ?? "the active file"} and how its main pieces fit together.`);
    } else if (kind === "tests") {
      await sendPrompt(`Write thorough unit tests for ${selection.trim() ? "the selected code" : (activePath ?? "this module")}, matching the project's existing test style.`);
    } else if (kind === "refactor") {
      await sendPrompt(`Refactor ${selection.trim() ? "this selected code" : (activePath ?? "this file")} to be cleaner, safer, and easier to read without changing behavior.`);
    } else {
      try {
        const diff = await gitDiff(root.path, "");
        if (!diff.trim()) {
          await sendPrompt("Check the current files for potential bugs, edge cases, and improvements.");
        } else {
          await sendPrompt(`Review these uncommitted Git changes for bugs, security issues, and edge cases:\n\n\`\`\`diff\n${diff.slice(0, 14_000)}\n\`\`\``);
        }
      } catch {
        await sendPrompt("Review the current open files for bugs, security issues, and edge cases.");
      }
    }
  };

  if (status !== "signed_in") {
    return (
      <aside className="assistant" aria-label="Assistant">
        <AssistantHead />
        <div className="assistant__empty">
          <Sparkles size={20} strokeWidth={1.5} aria-hidden />
          <p>Sign in to use the assistant.</p>
          <Button size="sm" variant="primary" onClick={() => useLayout.getState().openSettings("account")}>
            Sign in
          </Button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="assistant" aria-label="Assistant">
      <AssistantHead />
      <div className="assistant__log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="assistant__empty">
            <Sparkles size={20} strokeWidth={1.5} aria-hidden />
            <p>
              {mode === "agent"
                ? "Describe a change. The assistant proposes edits and commands; you review each one before anything happens."
                : "Ask about the open file or your selection."}
            </p>
          </div>
        ) : (
          messages.map((m) => <MessageView key={m.id} message={m} onFixRun={(cmd, out) => void sendPrompt(`The command \`${cmd}\` failed. Inspect the output below and propose a fix:\n\n\`\`\`\n${out.slice(-4000)}\n\`\`\``)} />)
        )}
        <div ref={end} />
      </div>
      <form className="assistant__composer" onSubmit={(e) => void send(e)}>
        <div className="assistant__quick" role="group" aria-label="Quick actions">
          <button type="button" className="assistant__chip" disabled={streaming} onClick={() => void runQuickAction("explain")}>
            Explain
          </button>
          <button type="button" className="assistant__chip" disabled={streaming} onClick={() => void runQuickAction("diff")}>
            Review diff
          </button>
          <button type="button" className="assistant__chip" disabled={streaming} onClick={() => void runQuickAction("tests")}>
            Write tests
          </button>
          <button type="button" className="assistant__chip" disabled={streaming} onClick={() => void runQuickAction("refactor")}>
            Refactor
          </button>
        </div>
        {(context.included.length > 0 || selection.trim()) && (
          <p className="assistant__context" title={[...context.included, ...context.omitted.map((p) => `${p} (left out)`)].join("\n")}>
            Context: {context.included.length === 0 ? "no files" : context.included.length === 1 ? context.included[0] : `${context.included[0]} + ${context.included.length - 1} open file${context.included.length === 2 ? "" : "s"}`}
            {context.omitted.length > 0 && ` · ${context.omitted.length} left out (too large)`}
            {selection.trim() && ` · your selection (${selection.split("\n").length} lines)`}
          </p>
        )}
        {project.rules.length > 0 && <p className="assistant__context">Follows {project.rules.join(", ")}</p>}
        <textarea
          className="input assistant__input"
          rows={3}
          aria-label="Message the assistant"
          placeholder={mode === "agent" ? "e.g. Add input validation to this form" : "e.g. What does this function return?"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="assistant__bar">
          <ModelPicker />
          {streaming ? (
            <Button size="sm" icon={<Square size={12} />} onClick={() => abort.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button size="sm" variant="primary" type="submit" icon={<Send size={13} />} disabled={!draft.trim()}>
              Send
            </Button>
          )}
        </div>
      </form>
    </aside>
  );
}

function AssistantHead() {
  const mode = useAssistant((s) => s.mode);
  const autopilot = useAssistant((s) => s.autopilot);
  const hasMessages = useAssistant((s) => s.messages.length > 0);
  return (
    <div className="assistant__head">
      <div className="segmented" role="radiogroup" aria-label="Assistant mode">
        {(Object.keys(ASSISTANT_MODES) as AssistantMode[]).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} className="segmented__item" onClick={() => useAssistant.getState().setMode(m)}>
            {ASSISTANT_MODES[m]}
          </button>
        ))}
      </div>
      {mode === "agent" && (
        <button
          type="button"
          className="assistant__autopilot"
          aria-pressed={autopilot}
          title={autopilot ? "Autopilot on: assistant can read files and search the workspace before proposing edits" : "Turn on Autopilot workspace reading"}
          onClick={() => useAssistant.getState().setAutopilot(!autopilot)}
        >
          Autopilot
        </button>
      )}
      <span className="assistant__spacer" />
      {hasMessages && (
        <IconButton label="Clear conversation" onClick={() => useAssistant.getState().clear()}>
          <Trash2 size={14} strokeWidth={1.6} />
        </IconButton>
      )}
      <IconButton label="Close assistant" onClick={() => useStudio.getState().setAssistantOpen(false)}>
        <X size={15} strokeWidth={1.6} />
      </IconButton>
    </div>
  );
}

function MessageView({ message, onFixRun }: { message: AssistantMessage; onFixRun?: (cmd: string, out: string) => void }) {
  const parts = useMemo(() => (message.role === "assistant" ? parseReply(message.content) : null), [message.role, message.content]);
  if (message.role === "user") {
    if (message.internal) {
      return (
        <details className="assistant__msg assistant__msg--internal">
          <summary>Workspace context read automatically</summary>
          <pre className="pv-selectable">{message.content.slice(0, 3_000)}</pre>
        </details>
      );
    }
    return <div className="assistant__msg assistant__msg--user pv-selectable">{message.content}</div>;
  }
  return (
    <div className="assistant__msg">
      {message.model && <p className="assistant__model">{message.model}</p>}
      {parts && !message.streaming && <ChangeSet messageId={message.id} parts={parts} />}
      {parts?.map((part, i) =>
        part.kind === "text" ? (
          <Markdown key={i} text={part.text} />
        ) : (
          <ProposalCard key={i} proposalKey={`${message.id}:${i}`} proposal={part.proposal} complete={part.complete && !message.streaming} onFixRun={onFixRun} />
        ),
      )}
      {message.streaming && !message.content && <p className="muted">Thinking…</p>}
      {message.error && (
        <p className="callout callout--error" role="alert">
          {message.error}
        </p>
      )}
    </div>
  );
}


/** For replies that change two or more files: apply, discard or undo them together. */
export function ChangeSet({ messageId, parts }: { messageId: string; parts: ReturnType<typeof parseReply> }) {
  const files: ChangeItem[] = [];
  parts.forEach((p, i) => {
    if (p.kind === "proposal" && p.complete && (p.proposal.kind === "file" || p.proposal.kind === "edit")) files.push({ key: `${messageId}:${i}`, path: p.proposal.path, content: contentOf(p.proposal) });
  });
  const decisions = useAssistant((s) => s.decisions);
  const activity = useAssistant((s) => s.activity);
  const [busy, setBusy] = useState(false);
  if (files.length < 2) return null;

  const pending = files.filter((f) => !decisions[f.key]);
  const appliedIds = files.flatMap((f) => {
    const d = decisions[f.key];
    if (d?.state !== "applied") return [];
    return activity.some((a) => a.id === d.activityId && a.status === "applied") ? [d.activityId] : [];
  });
  const paths = new Set(files.map((f) => f.path));

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="changeset" role="group" aria-label={`Change set: ${files.length} file changes`}>
      <div className="changeset__summary">
        <span className="changeset__title">
          {files.length} file changes{paths.size < files.length && ` (${paths.size} files)`}
        </span>
        <span className="muted">
          {pending.length > 0 ? `${pending.length} to review` : appliedIds.length > 0 ? `${appliedIds.length} applied` : "Reviewed"}
        </span>
      </div>
      <div className="changeset__actions">
        {pending.length > 0 && (
          <>
            <Button size="sm" variant="primary" icon={<Check size={13} />} disabled={busy} onClick={() => void run(() => useAssistant.getState().applyAll(pending))}>
              {busy ? "Applying…" : `Apply all (${pending.length})`}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => pending.forEach((f) => useAssistant.getState().decide(f.key, { state: "discarded" }))}>
              Discard all
            </Button>
          </>
        )}
        {appliedIds.length > 1 && (
          <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} disabled={busy} onClick={() => void run(() => useAssistant.getState().undoAll(appliedIds))}>
            Undo all ({appliedIds.length})
          </Button>
        )}
      </div>
    </div>
  );
}

function ProposalCard({
  proposalKey,
  proposal,
  complete,
  onFixRun,
}: {
  proposalKey: string;
  proposal: Proposal;
  complete: boolean;
  onFixRun?: (cmd: string, out: string) => void;
}) {
  const decision = useAssistant((s) => s.decisions[proposalKey]);
  const activity = useAssistant((s) => (decision && "activityId" in decision ? s.activity.find((a) => a.id === decision.activityId) : undefined));
  const root = useStudio((s) => s.root)!;
  const runs = useStudio((s) => s.runs);
  const [runId, setRunId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  if (proposal.kind === "read" || proposal.kind === "search" || proposal.kind === "list") {
    const Icon = proposal.kind === "search" ? Search : proposal.kind === "list" ? FolderOpen : FileCode2;
    const text =
      proposal.kind === "read"
        ? `Read ${proposal.path}`
        : proposal.kind === "search"
          ? `Search "${proposal.query}"`
          : `List ${proposal.dir || "."}`;
    return (
      <div className="proposal proposal__tool">
        <Icon size={13} strokeWidth={1.6} aria-hidden />
        <span>{text}</span>
      </div>
    );
  }

  if (proposal.kind === "run") {
    const matchedRun = runId !== null ? runs.find((r) => r.id === runId) : undefined;
    const run = async () => {
      setBusy(true);
      const id = await useStudio.getState().run(proposal.command, "assistant");
      setRunId(id);
      useAssistant.getState().recordRun(proposalKey, proposal.command, id !== null);
      setBusy(false);
    };
    return (
      <div className="proposal">
        <div className="proposal__head">
          <Play size={13} strokeWidth={1.6} aria-hidden />
          <span className="proposal__title">Run command</span>
          {decision?.state === "ran" && <span className="badge">Ran</span>}
          {decision?.state === "discarded" && <span className="badge badge--muted">Skipped</span>}
        </div>
        <pre className="proposal__command pv-selectable">{proposal.command}</pre>
        {matchedRun && !matchedRun.running && matchedRun.exitCode !== null && matchedRun.exitCode !== 0 && onFixRun && (
          <div className="button-row">
            <span className="badge badge--warn">Exit {matchedRun.exitCode}</span>
            <Button size="sm" variant="primary" icon={<Wrench size={12} />} onClick={() => onFixRun(proposal.command, matchedRun.output)}>
              Fix error with AI
            </Button>
          </div>
        )}
        {complete && !decision && (
          <div className="button-row">
            {root.trusted ? (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void run()}>
                Run
              </Button>
            ) : (
              <span className="muted">Allow commands for this folder (Source control panel) to run this.</span>
            )}
            <Button size="sm" variant="ghost" onClick={() => useAssistant.getState().decide(proposalKey, { state: "discarded" })}>
              Skip
            </Button>
          </div>
        )}
      </div>
    );
  }

  return <FileProposal proposalKey={proposalKey} path={proposal.path} content={contentOf(proposal)} complete={complete} decision={decision?.state} undone={activity?.status === "undone"} activity={activity} />;
}

function FileProposal({
  proposalKey,
  path,
  content,
  complete,
  decision,
  undone,
  activity,
}: {
  proposalKey: string;
  path: string;
  content: ChangeItem["content"];
  complete: boolean;
  decision?: "applied" | "discarded" | "ran";
  undone: boolean;
  activity?: ActivityEntry;
}) {
  const root = useStudio((s) => s.root)!;
  const [current, setCurrent] = useState<{ text: string; exists: boolean } | { error: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    readFile(root.path, path)
      .then((f) => !cancelled && setCurrent(f.binary ? { error: "Binary file" } : { text: f.content, exists: true }))
      .catch((err) => !cancelled && setCurrent(errorCode(err) === "not_found" ? { text: "", exists: false } : { error: errorMessage(err) }));
    return () => {
      cancelled = true;
    };
  }, [complete, root.path, path]);

  // Once applied, the change is shown as it was made, not against the file it produced.
  const made = useMemo((): { before: string; after: string } | { error: string } | null => {
    if (activity) return { before: activity.before ?? "", after: activity.after ?? "" };
    if (!current || "error" in current) return current;
    try {
      if (typeof content === "string") return { before: current.text, after: withLineEndings(current.text, content) };
      if (!current.exists) return { error: "There is no such file to edit." };
      return { before: current.text, after: content(current.text) };
    } catch (err) {
      return { error: errorMessage(err) };
    }
    // An edit is a new function on each render, but a finished message never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, activity, complete]);
  const diff = useMemo(() => (made && "after" in made ? diffLines(made.before.replace(/\r\n/g, "\n"), made.after.replace(/\r\n/g, "\n")) : null), [made]);
  const stats = diff ? diffStats(diff) : null;
  const shown = diff ? (expanded ? diff : withContext(diff, 3)) : [];

  return (
    <div className="proposal">
      <div className="proposal__head">
        <FileCode2 size={13} strokeWidth={1.6} aria-hidden />
        <button type="button" className="proposal__path" onClick={() => void useStudio.getState().openFile(path)} title="Open file">
          {path}
        </button>
        {current && "exists" in current && !current.exists && <span className="badge">New file</span>}
        {stats && (
          <span className="proposal__stats">
            <span className="diff-add">+{stats.added}</span> <span className="diff-del">−{stats.removed}</span>
          </span>
        )}
      </div>
      {!complete ? (
        <p className="muted proposal__pending">Writing proposal…</p>
      ) : made && "error" in made ? (
        <p className="callout callout--error">{made.error}</p>
      ) : diff ? (
        <>
          <pre className="diff diff--compact pv-selectable">
            {shown.map((l, i) =>
              l === null ? (
                <span key={i} className="diff__line" data-kind="gap">
                  {"⋯\n"}
                </span>
              ) : (
                <span key={i} className="diff__line" data-kind={l.kind === "same" ? undefined : l.kind}>
                  {l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}
                  {l.text}
                  {"\n"}
                </span>
              ),
            )}
          </pre>
          {diff.length > shown.filter(Boolean).length && !expanded && (
            <button type="button" className="proposal__more" onClick={() => setExpanded(true)}>
              Show whole file
            </button>
          )}
          <div className="button-row">
            {decision === "applied" && !undone ? (
              <>
                <span className="badge">
                  <Check size={11} /> Applied
                </span>
                <Button size="sm" variant="ghost" icon={<RotateCcw size={12} />} onClick={() => activity && void useAssistant.getState().undo(activity.id)}>
                  Undo
                </Button>
              </>
            ) : decision === "applied" && undone ? (
              <span className="badge badge--muted">Undone</span>
            ) : decision === "discarded" ? (
              <span className="badge badge--muted">Discarded</span>
            ) : stats && stats.added + stats.removed === 0 ? (
              <span className="muted">No changes from the current file.</span>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    await useAssistant.getState().applyFile(proposalKey, path, content);
                    setBusy(false);
                  }}
                >
                  Apply
                </Button>
                <Button size="sm" variant="ghost" onClick={() => useAssistant.getState().decide(proposalKey, { state: "discarded" })}>
                  Discard
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <p className="muted">Comparing with the current file…</p>
      )}
    </div>
  );
}
