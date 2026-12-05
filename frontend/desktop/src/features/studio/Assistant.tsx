import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, FileCode2, Play, RotateCcw, Send, Sparkles, Square, Trash2, X } from "lucide-react";
import { API_PATHS, type ChatTurn } from "@pexveth/api-contracts";
import { Button, IconButton } from "@pexveth/shared-ui";
import { sessionActions, useSession } from "../../stores/session";
import { useLayout } from "../../stores/layout";
import { readEvents } from "../chat/api";
import { Markdown } from "../chat/Markdown";
import { ModelPicker } from "../chat/ModelPicker";
import { useChat } from "../chat/store";
import { newId, useAssistant, type AssistantMessage } from "./assistant-store";
import { diffLines, diffStats, withContext } from "./diff";
import { errorCode, errorMessage, readFile } from "./native";
import { ASSISTANT_MODES, parseReply, systemPrompt, type AssistantMode, type Proposal } from "./proposals";
import { useStudio } from "./store";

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
  const readable = tabs.filter((t) => t.status === "ready" && !t.binary);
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

export function Assistant({ selection }: { selection: string }) {
  const status = useSession((s) => s.status);
  const root = useStudio((s) => s.root)!;
  const mode = useAssistant((s) => s.mode);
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

  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [messages]);
  useEffect(() => () => abort.current?.abort(), []);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || streaming) return;
    const store = useAssistant.getState();
    const history: ChatTurn[] = store.messages
      .filter((m) => !m.error && m.content)
      .slice(-HISTORY_TURNS)
      .map((m) => ({ role: m.role, content: m.content }));
    const userMsg: AssistantMessage = { id: newId("msg"), role: "user", content: text };
    const reply: AssistantMessage = { id: newId("msg"), role: "assistant", content: "", streaming: true };
    store.push(userMsg);
    store.push(reply);
    setDraft("");

    const messagesOut: ChatTurn[] = [
      { role: "system", content: `${systemPrompt(mode, root.name)}\n\n${currentContext(selection).text}` },
      ...history,
      { role: "user", content: text },
    ];
    const controller = new AbortController();
    abort.current = controller;
    let content = "";
    try {
      const res = await sessionActions.fetchStream(API_PATHS.chatStream, { model: modelRef, messages: messagesOut, allowPaid, allowFallback: true }, controller.signal);
      if (!res.body) throw new Error("The service returned an empty response.");
      for await (const event of readEvents(res.body)) {
        if (event.type === "route") store.patch(reply.id, { model: event.model });
        else if (event.type === "delta") {
          content += event.text;
          store.patch(reply.id, { content });
        } else if (event.type === "error") store.patch(reply.id, { error: event.message });
      }
    } catch (err) {
      if (!controller.signal.aborted) store.patch(reply.id, { error: errorMessage(err) });
    } finally {
      store.patch(reply.id, { streaming: false });
      abort.current = null;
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
          messages.map((m) => <MessageView key={m.id} message={m} />)
        )}
        <div ref={end} />
      </div>
      <form className="assistant__composer" onSubmit={(e) => void send(e)}>
        {(context.included.length > 0 || selection.trim()) && (
          <p className="assistant__context" title={[...context.included, ...context.omitted.map((p) => `${p} (left out)`)].join("\n")}>
            Context: {context.included.length === 0 ? "no files" : context.included.length === 1 ? context.included[0] : `${context.included[0]} + ${context.included.length - 1} open file${context.included.length === 2 ? "" : "s"}`}
            {context.omitted.length > 0 && ` · ${context.omitted.length} left out (too large)`}
            {selection.trim() && ` · your selection (${selection.split("\n").length} lines)`}
          </p>
        )}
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

function MessageView({ message }: { message: AssistantMessage }) {
  const parts = useMemo(() => (message.role === "assistant" ? parseReply(message.content) : null), [message.role, message.content]);
  if (message.role === "user") {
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
          <ProposalCard key={i} proposalKey={`${message.id}:${i}`} proposal={part.proposal} complete={part.complete && !message.streaming} />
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

type FileItem = { key: string; path: string; content: string };

/** For replies that change two or more files: apply, discard or undo them together. */
export function ChangeSet({ messageId, parts }: { messageId: string; parts: ReturnType<typeof parseReply> }) {
  const files: FileItem[] = [];
  parts.forEach((p, i) => {
    if (p.kind === "proposal" && p.complete && p.proposal.kind === "file") files.push({ key: `${messageId}:${i}`, path: p.proposal.path, content: p.proposal.content });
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

function ProposalCard({ proposalKey, proposal, complete }: { proposalKey: string; proposal: Proposal; complete: boolean }) {
  const decision = useAssistant((s) => s.decisions[proposalKey]);
  const activity = useAssistant((s) => (decision && "activityId" in decision ? s.activity.find((a) => a.id === decision.activityId) : undefined));
  const root = useStudio((s) => s.root)!;
  const [busy, setBusy] = useState(false);

  if (proposal.kind === "run") {
    const run = async () => {
      setBusy(true);
      const id = await useStudio.getState().run(proposal.command, "assistant");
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

  return <FileProposal proposalKey={proposalKey} path={proposal.path} content={proposal.content} complete={complete} decision={decision?.state} undone={activity?.status === "undone"} activityId={activity?.id} />;
}

function FileProposal({
  proposalKey,
  path,
  content,
  complete,
  decision,
  undone,
  activityId,
}: {
  proposalKey: string;
  path: string;
  content: string;
  complete: boolean;
  decision?: "applied" | "discarded" | "ran";
  undone: boolean;
  activityId?: string;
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

  const diff = useMemo(() => (current && "text" in current ? diffLines(current.text, content) : null), [current, content]);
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
      ) : current && "error" in current ? (
        <p className="callout callout--error">{current.error}</p>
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
                <Button size="sm" variant="ghost" icon={<RotateCcw size={12} />} onClick={() => activityId && void useAssistant.getState().undo(activityId)}>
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
