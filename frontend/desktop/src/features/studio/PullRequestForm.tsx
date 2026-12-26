import { useState, type FormEvent } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import { Button } from "@pexveth/shared-ui";
import { publish } from "./github";
import { errorMessage } from "./native";
import type { Runner } from "./race";

/** The last look before the work leaves this PC. Nothing is pushed until this is sent. */
export function PullRequestForm({ runner, repo, onClose, onDone }: { runner: Runner; repo: string; onClose: () => void; onDone: (pr: { number: number; url: string }) => void }) {
  const { issue } = runner;
  const [title, setTitle] = useState(issue ? issue.title : (runner.task.split("\n")[0] ?? "").slice(0, 100));
  const said = runner.state === "done" && runner.note && !/^(Finished|From an earlier session)$/.test(runner.note) ? `${runner.note}\n\n` : "";
  const tests = runner.tests ? `Tests ${runner.tests} on the author's PC.\n\n` : "";
  const [body, setBody] = useState(`${said}${tests}${issue ? `Closes #${issue.number}\n\n` : ""}Written with an AI model (${runner.name}) in PexVeth and checked by a person before opening.`);
  const [draft, setDraft] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onDone(await publish(runner.path, { repo, title: title.trim(), body, draft }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="race__form" aria-label="Pull request" onSubmit={(e) => void submit(e)}>
      <label className="field">
        <span className="field__label">Title</span>
        <input className="input input--sm" maxLength={250} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="field">
        <span className="field__label">Description</span>
        <textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Open as a draft
      </label>
      <p className="muted">
        This pushes a new branch with {runner.files} changed file{runner.files === 1 ? "" : "s"} to <strong>{repo}</strong> and opens a pull request there. Everyone who can see the repository can read it. Nothing is merged.
      </p>
      {runner.tests === "failed" && <p className="auth__error">The tests failed on this work.</p>}
      {error && (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <Button type="submit" size="sm" variant="primary" icon={<GitPullRequest size={13} />} disabled={busy || !title.trim()}>
          {busy ? "Pushing…" : "Push and open"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function PullRequestLink({ pr }: { pr: { number: number; url: string } }) {
  return (
    <p className="race__note">
      Pull request{" "}
      <a href={pr.url} target="_blank" rel="noreferrer">
        #{pr.number} <ExternalLink size={11} aria-hidden />
      </a>{" "}
      is open.
    </p>
  );
}
