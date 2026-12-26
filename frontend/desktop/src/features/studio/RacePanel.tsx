import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, FileDiff, FolderOpen, GitMerge, GitPullRequest, Play, Square, Trash2, X } from "lucide-react";
import { githubRepoOf, type GitHubIssue } from "@pexveth/api-contracts";
import { Button, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { chatKeys, listModels } from "../chat/api";
import { costLabel } from "../chat/ModelPicker";
import { useChat } from "../chat/store";
import { DiffView } from "./GitPanel";
import { githubConnected } from "./github";
import { IssuePicker } from "./IssuePicker";
import { diffWorktree, errorMessage, gitRemote, mergeWorktree, removeWorktree } from "./native";
import { PullRequestForm, PullRequestLink } from "./PullRequestForm";
import { forgetRunner, patch, refreshRace, startRace, stopRunner, useRace, type Contender, type Runner } from "./race";
import { detectTestCommand } from "./review";
import { isDirty, useStudio } from "./store";
import { closeTerminal, listTools, useTerminals } from "./terminals";
import { TrustPrompt } from "./TrustPrompt";

const MAX_CONTENDERS = 4;
const STATES: Record<Runner["state"], string> = { starting: "Starting", working: "Working", testing: "Testing", done: "Finished", failed: "Failed", stopped: "Stopped", terminal: "In terminal" };
const running = (r: Runner) => r.state === "starting" || r.state === "working" || r.state === "testing";

/** Several coding agents on one task, each in its own copy of the project; the user merges the best (D-040). */
export function RacePanel() {
  const root = useStudio((s) => s.root)!;
  const all = useRace((s) => s.runners);
  const runners = all.filter((r) => r.root === root.path);
  const [task, setTask] = useState("");
  const [chosen, setChosen] = useState<Contender[]>([]);
  const [model, setModel] = useState("");
  const [test, setTest] = useState(false);
  const [testCommand, setTestCommand] = useState("");
  const [starting, setStarting] = useState(false);
  const allowPaid = useChat((s) => s.allowPaid);
  const tools = useQuery({ queryKey: ["studio", "tools"], queryFn: listTools, enabled: root.trusted });
  const models = useQuery({ queryKey: chatKeys.models, queryFn: listModels, staleTime: 5 * 60_000 });

  const [issue, setIssue] = useState<GitHubIssue | null>(null);
  // Null unless the project is on GitHub and a token is connected.
  const github = useQuery({
    queryKey: ["studio", "github", root.path],
    queryFn: async () => {
      const repo = githubRepoOf((await gitRemote(root.path)).url);
      return repo ? { repo, connected: await githubConnected() } : null;
    },
    enabled: root.trusted,
    retry: false,
  });
  const repo = github.data?.connected ? github.data.repo : null;

  useEffect(() => {
    if (!root.trusted) return;
    let live = true;
    // Not a Git repository, or no copies: the form below says what is needed when it is used.
    void refreshRace(root.path).catch(() => {});
    void detectTestCommand(root.path).then((c) => live && setTestCommand((now) => now || c));
    return () => {
      live = false;
    };
  }, [root.path, root.trusted]);

  if (!root.trusted) {
    return (
      <div className="studio-side__section">
        <div className="studio-side__head">
          <span className="studio-side__title">Agents side by side</span>
        </div>
        <TrustPrompt reason="Agents work in copies of this folder and can run commands there." />
      </div>
    );
  }

  const idOf = (c: Contender) => (c.kind === "tool" ? `tool:${c.tool.id}` : `model:${c.ref}`);
  const toggle = (c: Contender) => setChosen((now) => (now.some((x) => idOf(x) === idOf(c)) ? now.filter((x) => idOf(x) !== idOf(c)) : [...now, c].slice(0, MAX_CONTENDERS)));
  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (!task.trim() || !chosen.length) return;
    setStarting(true);
    try {
      const problems = await startRace(root.path, task.trim(), chosen, test && testCommand.trim() ? testCommand.trim() : null, issue ? { number: issue.number, title: issue.title } : undefined);
      if (problems.length) notify({ tone: "error", title: "Some agents didn't start", description: problems.join(" ") });
      if (problems.length < chosen.length) {
        setTask("");
        setIssue(null);
      }
      if (chosen.some((c) => c.kind === "tool")) useStudio.getState().setTerminalOpen(true);
    } finally {
      setStarting(false);
    }
  };
  const usable = (models.data ?? []).filter((m) => allowPaid || costLabel(m) !== "Paid");

  return (
    <div className="studio-side__section">
      <div className="studio-side__head">
        <span className="studio-side__title">Agents side by side</span>
      </div>
      <form className="race__form" onSubmit={(e) => void start(e)}>
        <p className="muted">Give one task to up to {MAX_CONTENDERS} agents. Each works in its own copy, from your last commit. You compare and merge the one you like.</p>
        {repo && (
          <IssuePicker
            repo={repo}
            onPick={(text, from) => {
              setTask(text);
              setIssue(from);
            }}
          />
        )}
        {github.data && !github.data.connected && <p className="muted">Connect GitHub in Integrations to start from an issue and open pull requests.</p>}
        {issue && (
          <p className="muted">
            Working on issue #{issue.number}. Read the task below before you start: other people wrote it.{" "}
            <button type="button" className="link" onClick={() => (setIssue(null), setTask(""))}>
              Clear
            </button>
          </p>
        )}
        <textarea className="input" rows={issue ? 8 : 3} aria-label="Task for the agents" placeholder="What should they do?" value={task} onChange={(e) => setTask(e.target.value)} />
        <fieldset className="field">
          <legend className="field__label">Agents</legend>
          {tools.data?.map((t) => (
            <label key={t.id} className="check">
              <input type="checkbox" checked={chosen.some((c) => idOf(c) === `tool:${t.id}`)} onChange={() => toggle({ kind: "tool", tool: t })} /> {t.name}
            </label>
          ))}
          {chosen.map(
            (c) =>
              c.kind === "model" && (
                <label key={c.ref} className="check">
                  <input type="checkbox" checked onChange={() => toggle(c)} /> {c.name}
                </label>
              ),
          )}
          <select
            className="input input--sm"
            aria-label="Add a model"
            value={model}
            disabled={chosen.length >= MAX_CONTENDERS}
            onChange={(e) => {
              const m = usable.find((x) => x.ref === e.target.value);
              if (m && !chosen.some((c) => idOf(c) === `model:${m.ref}`)) toggle({ kind: "model", ref: m.ref, name: m.displayName });
              setModel("");
            }}
          >
            <option value="">{models.isPending ? "Loading models…" : "Add a model…"}</option>
            {usable.map((m) => (
              <option key={m.ref} value={m.ref}>
                {m.displayName} · {m.providerName} · {costLabel(m)}
              </option>
            ))}
          </select>
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} /> Test what the models write
        </label>
        {test && (
          <>
            <input className="input input--sm" aria-label="Test command" spellCheck={false} placeholder="npm test" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} />
            <small className="field__hint">This runs the models' code on your PC without asking again. A new copy has no installed packages, so include that step, for example: pnpm install && pnpm test</small>
          </>
        )}
        <Button type="submit" variant="primary" size="sm" icon={<Play size={13} />} disabled={!task.trim() || !chosen.length || starting}>
          {starting ? "Making copies…" : chosen.length > 1 ? `Start ${chosen.length} agents` : "Start"}
        </Button>
      </form>
      <ul className="race__list" aria-label="Agents' copies">
        {runners.map((r) => (
          <RunnerCard key={r.path} runner={r} repo={repo} />
        ))}
      </ul>
    </div>
  );
}

function RunnerCard({ runner: r, repo }: { runner: Runner; repo: string | null }) {
  const [proposing, setProposing] = useState(false);
  const [diff, setDiff] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const act = async (title: string, work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      notify({ tone: "error", title, description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  const merge = () =>
    act("Couldn't merge", async () => {
      if (useStudio.getState().tabs.some(isDirty)) throw new Error("Save or close files with unsaved changes first.");
      await mergeWorktree(r.root, r.path, r.task ? r.task.split("\n")[0]!.slice(0, 72) : `Merge ${r.name}'s work`);
      notify({ tone: "success", title: `Merged ${r.name}'s changes`, description: "The other copies are still here to compare or discard." });
      useStudio.getState().touch();
    });
  const discard = () =>
    act("Couldn't discard", async () => {
      stopRunner(r.path);
      // A program still running in the folder would keep Windows from deleting it.
      for (const s of useTerminals.getState().sessions.filter((t) => t.root === r.path)) await closeTerminal(s.id);
      await removeWorktree(r.root, r.path);
      forgetRunner(r.path);
    });
  const show = () =>
    act("Couldn't load the changes", async () => {
      await refreshRace(r.root);
      setDiff((await diffWorktree(r.root, r.path)) || "No changes yet.");
    });
  return (
    <li className="race__card" aria-label={r.name}>
      <div className="race__head">
        <strong>{r.name}</strong>
        <span className="race__state" data-state={r.state} role="status">
          {running(r) && <Spinner label={STATES[r.state]} />}
          {!running(r) && STATES[r.state]}
        </span>
      </div>
      {r.note && <p className="race__note">{r.note}</p>}
      <p className="muted">
        {r.files} file{r.files === 1 ? "" : "s"} changed
        {r.tests && (
          <span className={r.tests === "passed" ? "review__ok" : "review__bad"}>
            {" "}
            {r.tests === "passed" ? <Check size={12} aria-hidden /> : <X size={12} aria-hidden />} tests {r.tests}
          </span>
        )}
      </p>
      {r.tests === "failed" && r.output && (
        <details>
          <summary>Test output</summary>
          <pre className="diff pv-selectable">{r.output}</pre>
        </details>
      )}
      <div className="button-row">
        {running(r) ? (
          <Button size="sm" icon={<Square size={12} />} onClick={() => stopRunner(r.path)}>
            Stop
          </Button>
        ) : (
          <>
            <Button size="sm" icon={<FileDiff size={13} />} disabled={busy} onClick={() => (diff === null ? void show() : setDiff(null))}>
              {diff === null ? "Changes" : "Hide"}
            </Button>
            <Button size="sm" icon={<GitMerge size={13} />} disabled={busy} onClick={() => void merge()}>
              Merge
            </Button>
            {repo && !r.pr && (
              // The changes have to be on screen first, so nobody publishes what they haven't seen.
              <Button size="sm" icon={<GitPullRequest size={13} />} disabled={busy || diff === null || r.files === 0 && r.state !== "terminal"} title={diff === null ? "Look at the changes first" : undefined} onClick={() => setProposing(true)}>
                Pull request
              </Button>
            )}
          </>
        )}
        <Button size="sm" variant="ghost" icon={<FolderOpen size={13} />} title={r.path} onClick={() => useStudio.getState().openRoot({ path: r.path, name: `${r.name} (copy)`, trusted: true })}>
          Open
        </Button>
        {confirm ? (
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void discard()}>
            Delete this copy
          </Button>
        ) : (
          <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => setConfirm(true)}>
            Discard
          </Button>
        )}
      </div>
      {r.pr && <PullRequestLink pr={r.pr} />}
      {proposing && repo && (
        <PullRequestForm
          runner={r}
          repo={repo}
          onClose={() => setProposing(false)}
          onDone={(pr) => {
            setProposing(false);
            patch(r.path, { pr });
            notify({ tone: "success", title: `Pull request #${pr.number} is open` });
          }}
        />
      )}
      {diff !== null && <DiffView text={diff} />}
    </li>
  );
}
