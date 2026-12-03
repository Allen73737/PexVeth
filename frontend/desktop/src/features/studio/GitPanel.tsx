import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, RefreshCw, ShieldCheck } from "lucide-react";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { errorCode, errorMessage, gitCommit, gitDiff, gitStatus } from "./native";
import { useStudio } from "./store";
import { TrustPrompt } from "./TrustPrompt";

const LABELS: Record<string, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict", "?": "Untracked" };

function describe(code: string): { letter: string; label: string } {
  const letter = (code.trim()[0] ?? "?").toUpperCase();
  return { letter: letter === "?" ? "U" : letter, label: LABELS[letter] ?? "Changed" };
}

export function GitPanel() {
  const root = useStudio((s) => s.root)!;
  const revision = useStudio((s) => s.revision);
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [diff, setDiff] = useState<{ path: string; text: string } | null>(null);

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

  const commit = async () => {
    setCommitting(true);
    try {
      await gitCommit(root.path, message);
      setMessage("");
      setDiff(null);
      notify({ tone: "success", title: "Committed" });
      await queryClient.invalidateQueries({ queryKey: ["studio", "git", root.path] });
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
          <p className="git__branch">
            <GitBranch size={13} strokeWidth={1.6} aria-hidden /> {status.data.branch ?? "detached HEAD"}
          </p>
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
              {committing ? "Committing…" : `Commit all (${status.data.changes.length})`}
            </Button>
          </div>
          {status.data.changes.length === 0 ? (
            <p className="tree__status">No changes.</p>
          ) : (
            <ul className="git__changes">
              {status.data.changes.map((c) => {
                const d = describe(c.code);
                return (
                  <li key={c.path}>
                    <button type="button" className="git__change" data-active={diff?.path === c.path || undefined} onClick={() => void showDiff(c.path)} title={`${d.label}: ${c.path}`}>
                      <span className="git__path">{c.path}</span>
                      <span className="git__code" data-kind={d.letter} aria-label={d.label}>
                        {d.letter}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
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
        </>
      )}
      <p className="studio-side__foot">
        <ShieldCheck size={12} strokeWidth={1.6} aria-hidden /> Commands allowed in this folder
      </p>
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
