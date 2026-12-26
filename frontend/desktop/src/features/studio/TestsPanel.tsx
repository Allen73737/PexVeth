import { useEffect, useState } from "react";
import { Check, CircleSlash, Play, RefreshCw, Sparkles, Square, X } from "lucide-react";
import { Button, IconButton, Spinner } from "@pexveth/shared-ui";
import { sendPrompt, useAgent } from "./agent";
import { errorMessage } from "./native";
import { useStudio } from "./store";
import { canRunFile, findProjects, runOf, runTests, shownDir, stopTests, useTests, type TestCase, type TestProject } from "./tests";
import { TrustPrompt } from "./TrustPrompt";

const MARK = { passed: <Check size={12} aria-label="passed" />, failed: <X size={12} aria-label="failed" />, skipped: <CircleSlash size={12} aria-label="skipped" /> };

/** The project's tests: run them, see what failed and why, open the line, or have it fixed. */
export function TestsPanel() {
  const root = useStudio((s) => s.root)!;
  const projects = useTests((s) => s.projects);
  const [error, setError] = useState<string | null>(null);
  const look = () => {
    setError(null);
    findProjects(root.path).then(
      (found) => useTests.setState({ projects: found }),
      (err: unknown) => setError(errorMessage(err)),
    );
  };
  useEffect(() => {
    if (!useTests.getState().projects) look();
    // Once per folder; the panel is made anew for each.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="studio-side__section">
      <div className="studio-side__head">
        <span className="studio-side__title">Tests</span>
        <span className="studio-side__spacer" />
        <IconButton label="Look for tests again" onClick={look}>
          <RefreshCw size={14} strokeWidth={1.6} />
        </IconButton>
      </div>
      <div className="tests">
        {error ? (
          <p className="auth__error">{error}</p>
        ) : !projects ? (
          <Spinner label="Looking for tests" />
        ) : projects.length === 0 ? (
          <p className="muted">No tests found. PexVeth knows Vitest, Jest, pytest, Cargo and Go tests.</p>
        ) : !root.trusted ? (
          <TrustPrompt reason="Running tests runs this project's code." />
        ) : (
          projects.map((p) => <Project key={`${p.runner}:${p.dir}`} project={p} />)
        )}
      </div>
    </div>
  );
}

function Project({ project }: { project: TestProject }) {
  const root = useStudio((s) => s.root)!;
  const run = useTests((s) => runOf(project, s.runs));
  const working = useAgent((s) => s.working);
  const running = run?.state === "running";
  const cases = run?.cases ?? [];
  const count = (status: TestCase["status"]) => cases.filter((c) => c.status === status).length;
  const failed = cases.filter((c) => c.status === "failed");
  const groups = new Map<string, TestCase[]>();
  for (const c of cases) groups.set(c.file ?? "", [...(groups.get(c.file ?? "") ?? []), c]);
  const bad = (list: TestCase[]) => Number(list.some((c) => c.status === "failed"));

  const fix = () => {
    useStudio.getState().setAssistantOpen(true);
    const list = failed.slice(0, 8).map((c) => `- ${c.name}${c.file ? ` (${c.file}${c.line ? `:${c.line}` : ""})` : ""}\n\`\`\`\`\n${(c.message ?? "").slice(0, 1_200)}\n\`\`\`\``);
    void sendPrompt(`These tests fail (\`${project.command}\`${project.dir ? ` in ${project.dir}` : ""}). Find out why and fix the cause, not the test, unless the test itself is wrong:\n${list.join("\n")}`);
  };

  return (
    <section className="tests__project" aria-label={`${project.runner} in ${shownDir(root.path, project)}`}>
      <div className="tests__head">
        <span title={project.command}>
          {shownDir(root.path, project)} <span className="muted">{project.runner}</span>
        </span>
        {running ? (
          <Button size="sm" icon={<Square size={11} />} onClick={() => stopTests(project)}>
            Stop
          </Button>
        ) : (
          <Button size="sm" icon={<Play size={12} />} onClick={() => void runTests(project)}>
            Run all
          </Button>
        )}
      </div>
      {running && <Spinner label={run.only ? `Running ${run.only}` : "Running tests"} />}
      {run?.state === "error" && (
        <>
          <p className="auth__error">The tests gave no result. The end of the output:</p>
          <pre className="tests__output pv-selectable">{run.error}</pre>
        </>
      )}
      {cases.length > 0 && (
        <p className="tests__sum" role="status">
          {count("failed") > 0 && <span className="diff-del">{count("failed")} failed</span>} {count("passed")} passed{count("skipped") > 0 && `, ${count("skipped")} skipped`}
        </p>
      )}
      {failed.length > 0 && !running && (
        <Button size="sm" variant="primary" icon={<Sparkles size={13} />} disabled={working} onClick={fix}>
          Fix with the assistant
        </Button>
      )}
      {[...groups]
        .sort((a, b) => bad(b[1]) - bad(a[1]) || a[0].localeCompare(b[0]))
        .map(([file, list]) => (
          <details key={file} className="tests__file" open={!!bad(list)}>
            <summary>
              <span data-status={bad(list) ? "failed" : "passed"}>{bad(list) ? MARK.failed : MARK.passed}</span>
              <span className="tests__name" title={file}>
                {file ? (project.dir ? file.slice(project.dir.length + 1) : file) : "Tests"} ({list.length})
              </span>
              {file && canRunFile(project) && !running && (
                <IconButton label={`Run ${file}`} onClick={(e) => (e.preventDefault(), void runTests(project, file))}>
                  <Play size={12} />
                </IconButton>
              )}
            </summary>
            <ul>
              {[...list].sort((a, b) => Number(b.status === "failed") - Number(a.status === "failed")).slice(0, 300).map((c, i) => (
                <li key={i}>
                  <button type="button" disabled={!c.file} onClick={() => void useStudio.getState().openFile(c.file!, c.line ?? undefined)}>
                    <span data-status={c.status}>{MARK[c.status]}</span> {c.name}
                  </button>
                  {c.message && <pre className="tests__output pv-selectable">{c.message.slice(0, 2_000)}</pre>}
                </li>
              ))}
            </ul>
          </details>
        ))}
    </section>
  );
}
