import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, GitBranch, GitBranchPlus, Minus, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { errorCode, errorMessage, gitBranches, gitCommit, gitDiff, gitStage, gitStatus, gitSwitch, gitUnstage, type GitStatus } from "./native";
import { GitHistory } from "./GitHistory";
import { RemoteBar } from "./RemoteBar";
import { ReviewLoop } from "./ReviewLoop";
import { useStudio } from "./store";
import { TrustPrompt } from "./TrustPrompt";

const LABELS: Record<string, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict", "?": "Untracked" };

function describe(code: string): { letter: string; label: string } {
  const letter = (code.trim()[0] ?? "?").toUpperCase();
  return { letter: letter === "?" ? "U" : letter, label: LABELS[letter] ?? "Changed" };
}

type Change = GitStatus["changes"][number];

/**
 * Porcelain codes are two letters: X is the index (staged), Y the working tree. A file edited
 * again after staging (`MM`) appears in both lists; untracked files (`??`) only as unstaged.
 */
export function splitChanges(changes: Change[]): { staged: Change[]; unstaged: Change[] } {
  const staged: Change[] = [];
  const unstaged: Change[] = [];
  for (const c of changes) {
    const [x = " ", y = " "] = c.code;
    if (c.code === "??") {
      unstaged.push(c);
      continue;
    }
    if (x !== " ") staged.push({ path: c.path, code: `${x} ` });
    if (y !== " ") unstaged.push({ path: c.path, code: ` ${y}` });
  }
  return { staged, unstaged };
}

export function GitPanel() {
  const root = useStudio((s) => s.root)!;
  const revision = useStudio((s) => s.revision);
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null);
  const [busyPaths, setBusyPaths] = useState<Set<string>>(new Set());

  const status = useQuery({
    queryKey: ["studio", "git", root.path, revision],
    queryFn: () => gitStatus(root.path),
    enabled: root.trusted,
    retry: false,
  });

  if (!root.trusted) {
    return (
      <div className="studio-side__section">
        <div className="studio-side__head">
          <span className="studio-side__title">Source control</span>
        </div>
        <TrustPrompt reason="Git runs commands in this folder." />
      </div>
    );
  }

  const showDiff = async (path: string) => {
    try {
      setDiff({ path, text: (await gitDiff(root.path, path)) || "No textual changes." });
    } catch (err) {
      notify({ tone: "error", title: "Could not load the diff", description: errorMessage(err) });
    }
  };

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["studio", "git", root.path] });

  const move = async (paths: string[], stage: boolean) => {
    setBusyPaths((b) => new Set([...b, ...paths]));
    try {
      await (stage ? gitStage : gitUnstage)(root.path, paths);
      await refresh();
    } catch (err) {
      notify({ tone: "error", title: stage ? "Could not stage" : "Could not unstage", description: errorMessage(err) });
    } finally {
      setBusyPaths((b) => new Set([...b].filter((p) => !paths.includes(p))));
    }
  };

  const split = status.data?.repository ? splitChanges(status.data.changes) : { staged: [], unstaged: [] };
  const stagedOnly = split.staged.length > 0;

  const commit = async () => {
    setCommitting(true);
    try {
      await gitCommit(root.path, message, !stagedOnly);
      setMessage("");
      setDiff(null);
      notify({ tone: "success", title: stagedOnly ? `Committed ${split.staged.length} staged file${split.staged.length === 1 ? "" : "s"}` : "Committed all changes" });
      await refresh();
    } catch (err) {
      notify({ tone: "error", title: "Commit failed", description: errorMessage(err) });
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="studio-side__section">
      <div className="studio-side__head">
        <span className="studio-side__title">Source control</span>
        <IconButton label="Refresh Git status" onClick={() => void status.refetch()}>
          <RefreshCw size={14} strokeWidth={1.6} />
        </IconButton>
      </div>
      {status.isPending ? (
        <Spinner label="Reading Git status" />
      ) : status.isError ? (
        <p className="tree__status tree__status--error" role="alert">
          {errorCode(status.error) === "git_missing"
            ? "Git is not installed. Install it from git-scm.com, then refresh."
            : errorMessage(status.error)}
        </p>
      ) : !status.data.repository ? (
        <div className="studio-empty-note">
          <p>This folder is not a Git repository.</p>
          <Button size="sm" onClick={() => void useStudio.getState().run("git init", "user")}>
            Initialize repository
          </Button>
        </div>
      ) : (
        <>
          <BranchSwitcher root={root.path} current={status.data.branch} onSwitched={() => void refresh()} />
          <RemoteBar root={root.path} branch={status.data.branch} revision={revision} />
          <ReviewLoop root={root.path} changes={status.data.changes} onMessage={setMessage} />
          <div className="git__commit">
            <textarea
              className="input git__message"
              rows={3}
              aria-label="Commit message"
              placeholder="Commit message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && message.trim()) void commit();
              }}
            />
            <Button
              variant="primary"
              size="sm"
              disabled={!message.trim() || committing || status.data.changes.length === 0}
              onClick={() => void commit()}
            >
              {committing ? "Committing…" : stagedOnly ? `Commit staged (${split.staged.length})` : `Commit all (${status.data.changes.length})`}
            </Button>
          </div>
          {status.data.changes.length === 0 ? (
            <p className="tree__status">No changes.</p>
          ) : (
            <>
              {(
                [
                  ["Staged", split.staged, false],
                  ["Changes", split.unstaged, true],
                ] as const
              ).map(
                ([title, list, stage]) =>
                  list.length > 0 && (
                    <section key={title} className="git__group" aria-label={`${title} (${list.length})`}>
                      <div className="git__group-head">
                        <span>
                          {title} <span className="git__count">{list.length}</span>
                        </span>
                        <Button size="sm" variant="ghost" disabled={list.some((c) => busyPaths.has(c.path))} onClick={() => void move(list.map((c) => c.path), stage)}>
                          {stage ? "Stage all" : "Unstage all"}
                        </Button>
                      </div>
                      <ul className="git__changes">
                        {list.map((c) => {
                          const d = describe(c.code);
                          return (
                            <li key={c.path} className="git__row">
                              <button
                                type="button"
                                className="git__change"
                                data-active={diff?.path === c.path || undefined}
                                onClick={() => void showDiff(c.path)}
                                title={`${d.label}: ${c.path}`}
                              >
                                <span className="git__path">{c.path}</span>
                                <span className="git__code" data-kind={d.letter} aria-label={d.label}>
                                  {d.letter}
                                </span>
                              </button>
                              <IconButton label={`${stage ? "Stage" : "Unstage"} ${c.path}`} disabled={busyPaths.has(c.path)} onClick={() => void move([c.path], stage)}>
                                {stage ? <Plus size={13} strokeWidth={1.8} /> : <Minus size={13} strokeWidth={1.8} />}
                              </IconButton>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ),
              )}
            </>
          )}
          {diff && (
            <section className="git__diff" aria-label={`Changes in ${diff.path}`}>
              <div className="git__diff-head">
                <span>{diff.path}</span>
                <Button size="sm" variant="ghost" onClick={() => void useStudio.getState().openFile(diff.path)}>
                  Open
                </Button>
              </div>
              <DiffView text={diff.text} />
            </section>
          )}
          <GitHistory root={root.path} branch={status.data.branch} />
        </>
      )}
      <p className="studio-side__foot">
        <ShieldCheck size={12} strokeWidth={1.6} aria-hidden /> Commands allowed in this folder
      </p>
    </div>
  );
}

function BranchSwitcher({ root, current, onSwitched }: { root: string; current: string | null; onSwitched: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const branches = useQuery({ queryKey: ["studio", "git", root, "branches", current], queryFn: () => gitBranches(root), enabled: open, retry: false });

  const go = async (target: string, create: boolean) => {
    setBusy(true);
    try {
      await gitSwitch(root, target, create);
      notify({ tone: "success", title: create ? `Created and switched to ${target}` : `Switched to ${target}` });
      setOpen(false);
      setName("");
      onSwitched();
    } catch (err) {
      // Git's own message, e.g. "Your local changes would be overwritten": nothing is stashed or discarded.
      notify({ tone: "error", title: create ? "Could not create the branch" : "Could not switch branch", description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) void go(name.trim(), true);
  };

  return (
    <div className="git__branch-wrap">
      <button type="button" className="git__branch" aria-expanded={open} aria-controls="git-branches" onClick={() => setOpen((o) => !o)}>
        <GitBranch size={13} strokeWidth={1.6} aria-hidden />
        <span className="git__branch-name">{current ?? "detached HEAD"}</span>
        <ChevronDown size={13} strokeWidth={1.6} aria-hidden />
        <span className="sr-only">Switch branch</span>
      </button>
      {open && (
        <div className="git__branches" id="git-branches">
          {branches.isPending ? (
            <Spinner label="Loading branches" />
          ) : branches.isError ? (
            <p className="tree__status tree__status--error" role="alert">
              {errorMessage(branches.error)}
            </p>
          ) : (
            <ul aria-label="Branches">
              {branches.data.map((b) => (
                <li key={b.name}>
                  <button type="button" className="git__branch-item" disabled={b.current || busy} aria-current={b.current || undefined} onClick={() => void go(b.name, false)}>
                    <span>{b.name}</span>
                    {b.current && <Check size={13} strokeWidth={1.8} aria-label="Current branch" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form className="git__new-branch" onSubmit={create}>
            <input className="input input--sm" aria-label="New branch name" placeholder="new-branch-name" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
            <IconButton label="Create branch and switch to it" type="submit" disabled={!name.trim() || busy}>
              <GitBranchPlus size={14} strokeWidth={1.6} />
            </IconButton>
          </form>
        </div>
      )}
    </div>
  );
}

export function DiffView({ text }: { text: string }) {
  return (
    <pre className="diff pv-selectable">
      {text.split("\n").map((line, i) => {
        const kind = line.startsWith("+++") || line.startsWith("---") ? "meta" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : line.startsWith("@@") ? "hunk" : undefined;
        return (
          <span key={i} className="diff__line" data-kind={kind}>
            {line || " "}
            {"\n"}
          </span>
        );
      })}
    </pre>
  );
}
