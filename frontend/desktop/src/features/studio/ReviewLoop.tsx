import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, FlaskConical, PenLine, Sparkles, Square, Wrench, X } from "lucide-react";
import { Button, cx } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { useChat } from "../chat/store";
import { newId, useAssistant } from "./assistant-store";
import { diffStats, diffLines } from "./diff";
import { readFile, type GitStatus } from "./native";
import { parseReply } from "./proposals";
import { ask, collectDiff, COMMIT_PROMPT, detectTestCommand, filesForFix, FIX_PROMPT, fixRequest, parseReview, REVIEW_PROMPT, type Review } from "./review";
import { useStudio } from "./store";

const MAX_ATTEMPTS = 5;
const testKey = (root: string) => `pexveth.studio.testCommand:${root}`;

interface FixFile {
  key: string;
  path: string;
  content: string;
  added: number;
  removed: number;
}

type Busy = null | "review" | "fix" | "message";

/**
 * Before committing: an AI review of the changes, the project's tests, and fixes the user applies one
 * click at a time, until the tests pass. Nothing runs or changes without a click (docs/SECURITY.md §Studio).
 */
export function ReviewLoop({ root, changes, onMessage }: { root: string; changes: GitStatus["changes"]; onMessage: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [testCommand, setTestCommand] = useState(() => localStorage.getItem(testKey(root)) ?? "");
  const [runId, setRunId] = useState<number | null>(null);
  const [fix, setFix] = useState<{ note: string; files: FixFile[] } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const run = useStudio((s) => (runId === null ? undefined : s.runs.find((r) => r.id === runId)));
  const model = useChat((s) => s.modelRef);
  const allowPaid = useChat((s) => s.allowPaid);

  useEffect(() => {
    if (testCommand || !open) return;
    let live = true;
    void detectTestCommand(root).then((c) => live && c && setTestCommand(c));
    return () => {
      live = false;
    };
  }, [root, open, testCommand]);

  const testsFailed = run && !run.running && run.exitCode !== null && run.exitCode !== 0;
  const testsPassed = run && !run.running && run.exitCode === 0;

  const go = async (kind: Exclude<Busy, null>, fn: (signal: AbortSignal) => Promise<void>) => {
    const controller = new AbortController();
    abort.current = controller;
    setBusy(kind);
    try {
      await fn(controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) notify({ tone: "error", title: kind === "review" ? "Review failed" : kind === "fix" ? "Couldn't get a fix" : "Couldn't write a message", description: err instanceof Error ? err.message : String(err) });
    } finally {
      abort.current = null;
      setBusy(null);
    }
  };

  const startReview = () =>
    go("review", async (signal) => {
      const diff = await collectDiff(root, changes);
      if (!diff.text) throw new Error("There are no changes to review.");
      const answer = await ask(REVIEW_PROMPT, `${diff.cut ? "(The diff was cut short to fit.)\n" : ""}\`\`\`diff\n${diff.text}\n\`\`\``, { model, allowPaid, signal });
      setReview(parseReview(answer));
    });

  const runTests = async () => {
    const command = testCommand.trim();
    if (!command) return;
    localStorage.setItem(testKey(root), command);
    // The user's own command, run as they typed it, in the terminal panel where they can watch it.
    const id = await useStudio.getState().run(command, "user");
    if (id !== null) setRunId(id);
  };

  const askFix = () =>
    go("fix", async (signal) => {
      const diff = await collectDiff(root, changes);
      const named = (review?.findings ?? []).flatMap((f) => (f.file ? [f.file] : []));
      const files = await filesForFix(root, [...named, ...diff.files.filter((p) => !p.endsWith("/"))]);
      if (!files.length) throw new Error("None of the changed files can be shown to the model (too large or not text).");
      const answer = await ask(FIX_PROMPT, fixRequest(diff.text, review, testCommand, testsFailed ? (run?.output ?? "") : null, files), { model, allowPaid, signal });
      const allowed = new Set(files.map((f) => f.path));
      const id = newId("fix");
      const proposed: FixFile[] = [];
      for (const [i, part] of parseReply(answer).entries()) {
        if (part.kind !== "proposal" || !part.complete || part.proposal.kind !== "file") continue;
        const { path, content } = part.proposal;
        // Only files the model was shown; anything else is dropped rather than written blind.
        if (!allowed.has(path)) continue;
        const before = files.find((f) => f.path === path)?.content ?? (await readFile(root, path).catch(() => null))?.content ?? "";
        const stats = diffStats(diffLines(before, content));
        proposed.push({ key: `${id}:${i}`, path, content, added: stats.added, removed: stats.removed });
      }
      const note = parseReply(answer)
        .filter((p) => p.kind === "text")
        .map((p) => (p as { text: string }).text)
        .join("")
        .trim();
      if (!proposed.length) throw new Error(note ? `The model didn't propose a change: ${note.slice(0, 300)}` : "The model didn't propose a change.");
      setFix({ note, files: proposed });
    });

  const applyFix = async () => {
    if (!fix) return;
    const done = await useAssistant.getState().applyAll(fix.files.map(({ key, path, content }) => ({ key, path, content })));
    if (done === fix.files.length) {
      setFix(null);
      setAttempt((a) => a + 1);
      setReview(null);
      notify({ tone: "success", title: "Fix applied", description: testCommand ? "Run the tests again to check it. Undo is in the assistant's Activity." : "Undo is in the assistant's Activity." });
    }
  };

  const writeMessage = () =>
    go("message", async (signal) => {
      const diff = await collectDiff(root, changes);
      if (!diff.text) throw new Error("There are no changes to describe.");
      onMessage((await ask(COMMIT_PROMPT, diff.text, { model, allowPaid, signal })).replace(/^```\w*\n?|```$/g, "").trim());
    });

  return (
    <div className="review">
      <button type="button" className="review__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <Sparkles size={14} strokeWidth={1.7} aria-hidden />
        Review and fix
        {testsPassed && <span className="review__ok">tests pass</span>}
        {testsFailed && <span className="review__bad">tests fail</span>}
      </button>
      {open && (
        <div className="review__body">
          <div className="button-row">
            <Button size="sm" icon={<Sparkles size={13} />} disabled={!!busy || changes.length === 0} onClick={() => void startReview()}>
              {busy === "review" ? "Reviewing…" : "Review changes"}
            </Button>
            <Button size="sm" icon={<PenLine size={13} />} disabled={!!busy || changes.length === 0} onClick={() => void writeMessage()}>
              {busy === "message" ? "Writing…" : "Write commit message"}
            </Button>
            {busy && (
              <Button size="sm" variant="ghost" icon={<Square size={12} />} onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            )}
          </div>

          {review && (
            <div className="review__result" aria-label="Review">
              {review.summary && <p>{review.summary}</p>}
              {review.findings.length === 0 ? (
                <p className="review__ok">No problems found.</p>
              ) : (
                <ul className="review__findings">
                  {review.findings.map((f, i) => (
                    <li key={i}>
                      <span className={cx("review__sev", `review__sev--${f.severity}`)}>{f.severity}</span>
                      <div>
                        <strong>{f.title}</strong>
                        {f.file && (
                          <button type="button" className="review__file" onClick={() => void useStudio.getState().openFile(f.file!, f.line ?? undefined)}>
                            {f.file}
                            {f.line ? `:${f.line}` : ""}
                          </button>
                        )}
                        {f.detail && <p className="muted">{f.detail}</p>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="field">
            <label className="field__label" htmlFor="review-test">
              Test command
            </label>
            <div className="agent-change__row">
              <input id="review-test" className="input" spellCheck={false} placeholder="e.g. npm test" value={testCommand} onChange={(e) => setTestCommand(e.target.value)} />
              <Button size="sm" icon={<FlaskConical size={13} />} disabled={!testCommand.trim() || !!run?.running} onClick={() => void runTests()}>
                {run?.running ? "Running…" : attempt > 0 ? "Run again" : "Run tests"}
              </Button>
            </div>
            <small className="field__hint">Runs in this folder in the terminal below, exactly as written.</small>
          </div>
          {testsPassed && (
            <p className="review__ok" role="status">
              <Check size={13} /> <code>{run.command}</code> passed.
            </p>
          )}
          {testsFailed && (
            <p className="review__bad" role="status">
              <X size={13} /> <code>{run.command}</code> failed (exit {run.exitCode}).
            </p>
          )}

          {(testsFailed || (review?.findings.length ?? 0) > 0) && !fix && (
            <Button size="sm" variant="primary" icon={<Wrench size={13} />} disabled={!!busy || attempt >= MAX_ATTEMPTS} onClick={() => void askFix()}>
              {busy === "fix" ? "Working on a fix…" : attempt >= MAX_ATTEMPTS ? `Stopped after ${MAX_ATTEMPTS} fixes` : `Propose a fix${attempt ? ` (attempt ${attempt + 1} of ${MAX_ATTEMPTS})` : ""}`}
            </Button>
          )}

          {fix && (
            <div className="review__fix" role="group" aria-label="Proposed fix">
              {fix.note && <p className="muted">{fix.note.slice(0, 800)}</p>}
              <ul>
                {fix.files.map((f) => (
                  <li key={f.key}>
                    <button type="button" className="review__file" onClick={() => void useStudio.getState().openFile(f.path)}>
                      {f.path}
                    </button>{" "}
                    <span className="review__ok">+{f.added}</span> <span className="review__bad">−{f.removed}</span>
                  </li>
                ))}
              </ul>
              <div className="button-row">
                <Button size="sm" variant="primary" icon={<Check size={13} />} onClick={() => void applyFix()}>
                  Apply {fix.files.length === 1 ? "the change" : `all ${fix.files.length} changes`}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setFix(null)}>
                  Discard
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
