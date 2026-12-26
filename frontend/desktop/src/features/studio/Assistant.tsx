import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Check, Circle, FileCode2, FolderOpen, Play, Plus, RotateCcw, Search, Send, Sparkles, Square, Trash2, Wrench, X } from "lucide-react";
import { Button, IconButton } from "@pexveth/shared-ui";
import { useSession } from "../../stores/session";
import { useLayout } from "../../stores/layout";
import { Markdown } from "../chat/Markdown";
import { ModelPicker } from "../chat/ModelPicker";
import { runCommand, sendPrompt, stopTask, useAgent } from "./agent";
import { contentOf, keepChat, useAssistant, type AssistantMessage, type ActivityEntry, type ChangeItem } from "./assistant-store";
import { listChats, removeChat, type SavedChat } from "./chats";
import { buildContext } from "./context";
import { diffLines, diffStats, withContext } from "./diff";
import { withLineEndings } from "./edits";
import { errorCode, errorMessage, gitDiff, readFile } from "./native";
import { ASSISTANT_MODES, parseReply, type AssistantMode, type PlanStep, type Proposal } from "./proposals";
import { LEVELS, type Level } from "./permissions";
import { mention, mentionAt, suggestFiles } from "./mentions";
import { projectContext, type ProjectContext } from "./project-context";
import { useStudio } from "./store";

export function Assistant({ selection }: { selection: string }) {
  const status = useSession((s) => s.status);
  const root = useStudio((s) => s.root)!;
  const mode = useAssistant((s) => s.mode);
  const messages = useAssistant((s) => s.messages);
  const { working, waiting, queue, note } = useAgent();
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  /** The @name being typed, and which suggestion is marked. */
  const [naming, setNaming] = useState<{ from: number; query: string; index: number } | null>(null);
  const tabs = useStudio((s) => s.tabs);
  const activePath = useStudio((s) => s.activePath);
  const context = useMemo(() => buildContext(root.name, tabs, activePath, ""), [root.name, tabs, activePath]);

  const [project, setProject] = useState<ProjectContext>({ text: "", rules: [], files: [] });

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
  const plan = useMemo(() => latestPlan(messages), [messages]);

  const suggestions = useMemo(() => (naming ? suggestFiles(project.files, naming.query) : []), [naming, project.files]);
  const choose = (path: string) => {
    if (!naming) return;
    const text = `${draft.slice(0, naming.from)}${mention(path)} `;
    setDraft(text + draft.slice(naming.from + naming.query.length + 1).replace(/^ /, ""));
    setNaming(null);
    // After React has put the text in.
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(text.length, text.length);
    });
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!draft.trim()) return;
    const text = draft;
    setDraft("");
    setNaming(null);
    await sendPrompt(text, selection);
  };

  const runQuickAction = async (kind: "explain" | "diff" | "tests" | "refactor") => {
    if (kind === "explain") {
      await sendPrompt(selection.trim() ? "Explain this selected code step by step, including edge cases and invariants." : `Explain ${activePath ?? "the active file"} and how its main pieces fit together.`, selection);
    } else if (kind === "tests") {
      await sendPrompt(`Write thorough unit tests for ${selection.trim() ? "the selected code" : (activePath ?? "this module")}, matching the project's existing test style.`, selection);
    } else if (kind === "refactor") {
      await sendPrompt(`Refactor ${selection.trim() ? "this selected code" : (activePath ?? "this file")} to be cleaner, safer, and easier to read without changing behavior.`, selection);
    } else {
      try {
        const diff = await gitDiff(root.path, "");
        if (!diff.trim()) {
          await sendPrompt("Check the current files for potential bugs, edge cases, and improvements.", selection);
        } else {
          await sendPrompt(`Review these uncommitted Git changes for bugs, security issues, and edge cases:\n\n\`\`\`diff\n${diff.slice(0, 14_000)}\n\`\`\``, selection);
        }
      } catch {
        await sendPrompt("Review the current open files for bugs, security issues, and edge cases.", selection);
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
                ? "Describe a change. The assistant looks around, makes it step by step and checks its work. You choose above how much it does without asking."
                : "Ask about the open file or your selection."}
            </p>
            <EarlierChats root={root.path} />
          </div>
        ) : (
          messages.map((m) => <MessageView key={m.id} message={m} onFixRun={working ? undefined : (cmd, out) => void sendPrompt(`The command \`${cmd}\` failed. Inspect the output below and propose a fix:\n\n\`\`\`\n${out.slice(-4000)}\n\`\`\``)} />)
        )}
        <div ref={end} />
      </div>
      <form className="assistant__composer" onSubmit={(e) => void send(e)}>
        <div className="assistant__quick" role="group" aria-label="Quick actions">
          <button type="button" className="assistant__chip" disabled={working} onClick={() => void runQuickAction("explain")}>
            Explain
          </button>
          <button type="button" className="assistant__chip" disabled={working} onClick={() => void runQuickAction("diff")}>
            Review diff
          </button>
          <button type="button" className="assistant__chip" disabled={working} onClick={() => void runQuickAction("tests")}>
            Write tests
          </button>
          <button type="button" className="assistant__chip" disabled={working} onClick={() => void runQuickAction("refactor")}>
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
        {plan && <PlanView steps={plan} />}
        <TaskLine />
        {queue.length > 0 && <p className="assistant__context">It will read next: {queue.join(" · ")}</p>}
        {note && !working && (
          <p className="callout" role="status">
            {note}
          </p>
        )}
        {suggestions.length > 0 && (
          <ul className="assistant__files" role="listbox" id="assistant-files" aria-label="Files to name">
            {suggestions.map((f, i) => (
              <li key={f} id={`assistant-file-${i}`} role="option" aria-selected={i === naming!.index} onMouseDown={(e) => (e.preventDefault(), choose(f))}>
                {f}
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={area}
          aria-controls={suggestions.length ? "assistant-files" : undefined}
          aria-activedescendant={suggestions.length ? `assistant-file-${naming!.index}` : undefined}
          className="input assistant__input"
          rows={3}
          aria-label="Message the assistant"
          placeholder={waiting ? "Decide above, or tell it something" : working ? "Tell it something while it works" : mode === "agent" ? "e.g. Add input validation to @form.tsx" : "e.g. What does this function return?"}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            const at = mentionAt(e.target.value, e.target.selectionStart);
            setNaming(at && { ...at, index: 0 });
          }}
          onBlur={() => setNaming(null)}
          onKeyDown={(e) => {
            if (suggestions.length && naming) {
              const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
              if (step) setNaming({ ...naming, index: (naming.index + step + suggestions.length) % suggestions.length });
              else if (e.key === "Enter" || e.key === "Tab") choose(suggestions[naming.index]!);
              else if (e.key === "Escape") setNaming(null);
              if (step || e.key === "Enter" || e.key === "Tab" || e.key === "Escape") return e.preventDefault();
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="assistant__bar">
          <ModelPicker />
          <span className="button-row">
            {working && (
              <Button size="sm" icon={<Square size={12} />} onClick={stopTask}>
                Stop
              </Button>
            )}
            {(!working || draft.trim()) && (
              <Button size="sm" variant="primary" type="submit" icon={<Send size={13} />} disabled={!draft.trim()}>
                Send
              </Button>
            )}
          </span>
        </div>
      </form>
    </aside>
  );
}

/** What was discussed in this folder before, to go on with. */
function EarlierChats({ root }: { root: string }) {
  const [chats, setChats] = useState<SavedChat[]>([]);
  useEffect(() => {
    let gone = false;
    void keepChat()
      .then(() => listChats(root))
      .then((c) => !gone && setChats(c))
      .catch(() => {}); // Nothing to show then; starting a new chat still works.
    return () => {
      gone = true;
    };
  }, [root]);
  if (!chats.length) return null;
  return (
    <ul className="assistant__chats" aria-label="Earlier chats in this folder">
      {chats.map((c) => (
        <li key={c.id}>
          <button type="button" onClick={() => useAssistant.getState().openChat(c)}>
            <span>{c.title}</span>
            <span className="muted">{new Date(c.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
          </button>
          <IconButton label={`Delete chat: ${c.title}`} onClick={() => void removeChat(c.id).then(() => setChats((all) => all.filter((x) => x.id !== c.id)))}>
            <Trash2 size={13} strokeWidth={1.6} />
          </IconButton>
        </li>
      ))}
    </ul>
  );
}

/** The steps the assistant last wrote down for its task. */
export function latestPlan(messages: AssistantMessage[]): PlanStep[] | null {
  for (const m of [...messages].reverse()) {
    if (m.role === "user" && !m.internal) return null;
    if (m.role !== "assistant") continue;
    for (const p of parseReply(m.content).reverse()) if (p.kind === "proposal" && p.proposal.kind === "plan" && p.proposal.steps.length) return p.proposal.steps;
  }
  return null;
}

function PlanView({ steps }: { steps: PlanStep[] }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <details className="assistant__plan" open>
      <summary>
        Plan · {done} of {steps.length} done
      </summary>
      <ol>
        {steps.map((s, i) => (
          <li key={i} data-done={s.done || undefined}>
            {s.done ? <Check size={12} aria-label="done" /> : <Circle size={12} aria-label="to do" />}
            {s.text}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** What the task is doing or has changed, with one way back. */
function TaskLine() {
  const { working, waiting, replies } = useAgent();
  const decisions = useAssistant((s) => s.decisions);
  const activity = useAssistant((s) => s.activity);
  const [busy, setBusy] = useState(false);
  const mine = new Set(Object.entries(decisions).flatMap(([key, d]) => (d.state === "applied" && replies.includes(key.slice(0, key.lastIndexOf(":"))) ? [d.activityId] : [])));
  // The log is newest first; undoing goes through the list backwards.
  const applied = activity.filter((a) => mine.has(a.id) && a.status === "applied").reverse();
  const files = new Set(applied.map((a) => a.target)).size;
  if (!working && !files) return null;
  return (
    <div className="assistant__task" role="status">
      <span data-waiting={!!waiting || undefined}>
        {waiting ? `Waiting for you. ${waiting}` : working ? "Working…" : "Done."}
        {files > 0 && ` ${files} file${files === 1 ? "" : "s"} changed.`}
      </span>
      {!working && applied.length > 1 && (
        <Button
          size="sm"
          variant="ghost"
          icon={<RotateCcw size={12} />}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await useAssistant.getState().undoAll(applied.map((a) => a.id));
            setBusy(false);
          }}
        >
          Undo the whole task
        </Button>
      )}
    </div>
  );
}

function AssistantHead() {
  const mode = useAssistant((s) => s.mode);
  const autopilot = useAssistant((s) => s.autopilot);
  const level = useAssistant((s) => s.level);
  const hasMessages = useAssistant((s) => s.messages.length > 0);
  const working = useAgent((s) => s.working);
  return (
    <div className="assistant__head">
      <div className="segmented" role="radiogroup" aria-label="Assistant mode">
        {(Object.keys(ASSISTANT_MODES) as AssistantMode[]).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={mode === m} className="segmented__item" onClick={() => useAssistant.getState().setMode(m)}>
            {ASSISTANT_MODES[m]}
          </button>
        ))}
      </div>
      <button
          type="button"
          className="assistant__autopilot"
          aria-pressed={autopilot}
          title={autopilot ? "On: reads and searches files in this folder, and goes on by itself until the task is done" : "Off: sees only open files, and answers once"}
          onClick={() => useAssistant.getState().setAutopilot(!autopilot)}
        >
          Autopilot
        </button>
      {mode === "agent" && autopilot && (
        <select className="input assistant__level" aria-label="What it may do without asking" title={LEVELS[level].hint} value={level} onChange={(e) => useAssistant.setState({ level: e.target.value as Level })}>
          {(Object.keys(LEVELS) as Level[]).map((l) => (
            <option key={l} value={l}>
              {LEVELS[l].label}
            </option>
          ))}
        </select>
      )}
      <span className="assistant__spacer" />
      {hasMessages && !working && (
        <IconButton label="New chat (this one is kept)" onClick={() => useAssistant.getState().clear()}>
          <Plus size={15} strokeWidth={1.6} />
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
          <summary>What it saw</summary>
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
  const [busy, setBusy] = useState(false);

  if (proposal.kind === "plan") {
    return complete ? <p className="muted">Updated its plan ({proposal.steps.filter((s) => s.done).length} of {proposal.steps.length} done).</p> : null;
  }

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
    const matchedRun = decision?.state === "ran" ? runs.find((r) => r.id === decision.runId) : undefined;
    const run = async (always = false) => {
      setBusy(true);
      if (always) useAssistant.setState((s) => ({ allowed: [...s.allowed, proposal.command] }));
      await runCommand(proposalKey, proposal.command);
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
              <>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void run()}>
                  Run
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} title="Runs this exact command without asking until you open another folder or close PexVeth" onClick={() => void run(true)}>
                  Run, and don't ask again
                </Button>
              </>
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
  // Another change to the same file moves the lines this one looks for.
  const revision = useStudio((s) => s.revision);
  const [current, setCurrent] = useState<{ text: string; exists: boolean } | { error: string } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    readFile(root.path, path)
      .then((f) => !cancelled && setCurrent(f.binary ? { error: "Binary file" } : { text: f.content, exists: true }))
      .catch((err: unknown) => !cancelled && setCurrent(errorCode(err) === "not_found" ? { text: "", exists: false } : { error: errorMessage(err) }));
    return () => {
      cancelled = true;
    };
  }, [complete, root.path, path, revision]);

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
