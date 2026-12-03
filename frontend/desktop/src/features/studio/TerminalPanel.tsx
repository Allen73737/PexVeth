import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown, Eraser, Square, TerminalSquare } from "lucide-react";
import { IconButton } from "@pexveth/shared-ui";
import { killProcess, onProcessEvents } from "./native";
import { useStudio, type TerminalRun } from "./store";
import { TrustPrompt } from "./TrustPrompt";

/**
 * Command runner: each command runs in the workspace root through cmd.exe, with output streamed
 * live. Not an interactive TTY (no prompts or full-screen programs); see KNOWN_ISSUES KI-013.
 */
export function TerminalPanel() {
  const root = useStudio((s) => s.root)!;
  const runs = useStudio((s) => s.runs);
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let off: (() => void) | undefined;
    let disposed = false;
    void onProcessEvents(
      (e) => useStudio.getState().appendOutput(e.id, e.data),
      (e) => useStudio.getState().finishRun(e.id, e.code),
    ).then((unlisten) => (disposed ? unlisten() : (off = unlisten)));
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [runs]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const c = command.trim();
    if (!c) return;
    setHistory((h) => [...h.filter((x) => x !== c), c].slice(-50));
    setCursor(null);
    setCommand("");
    await useStudio.getState().run(c, "user");
  };

  return (
    <section className="terminal" aria-label="Terminal">
      <div className="terminal__head">
        <TerminalSquare size={14} strokeWidth={1.6} aria-hidden />
        <span className="terminal__title">Terminal</span>
        <span className="terminal__cwd" title={root.path}>
          {root.path}
        </span>
        <IconButton label="Clear finished commands" onClick={() => useStudio.getState().clearRuns()}>
          <Eraser size={14} strokeWidth={1.6} />
        </IconButton>
        <IconButton label="Hide terminal" onClick={() => useStudio.getState().setTerminalOpen(false)}>
          <ChevronDown size={15} strokeWidth={1.6} />
        </IconButton>
      </div>
      {!root.trusted ? (
        <TrustPrompt reason="The terminal runs commands in this folder." />
      ) : (
        <>
          <div className="terminal__log pv-selectable" ref={log}>
            {runs.length === 0 && <p className="terminal__hint">Run a command in {root.name}, e.g. `git status` or `pnpm test`.</p>}
            {runs.map((r) => (
              <RunView key={r.id} run={r} />
            ))}
          </div>
          <form className="terminal__input" onSubmit={(e) => void submit(e)}>
            <span className="terminal__prompt" aria-hidden>
              ›
            </span>
            <input
              aria-label="Command"
              spellCheck={false}
              autoComplete="off"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" && history.length) {
                  e.preventDefault();
                  const next = cursor === null ? history.length - 1 : Math.max(0, cursor - 1);
                  setCursor(next);
                  setCommand(history[next]!);
                } else if (e.key === "ArrowDown" && cursor !== null) {
                  e.preventDefault();
                  const next = cursor + 1;
                  if (next >= history.length) {
                    setCursor(null);
                    setCommand("");
                  } else {
                    setCursor(next);
                    setCommand(history[next]!);
                  }
                }
              }}
            />
          </form>
        </>
      )}
    </section>
  );
}

function RunView({ run }: { run: TerminalRun }) {
  return (
    <div className="terminal__run" data-state={run.running ? "running" : run.exitCode === 0 ? "ok" : "failed"}>
      <div className="terminal__cmd">
        <span className="terminal__prompt">›</span>
        <span>{run.command}</span>
        {run.origin === "assistant" && <span className="badge">Assistant</span>}
        <span className="terminal__status">
          {run.running ? (
            <IconButton label={`Stop ${run.command}`} onClick={() => void killProcess(run.id)}>
              <Square size={11} strokeWidth={2} />
            </IconButton>
          ) : run.exitCode === 0 ? (
            "exit 0"
          ) : (
            `exit ${run.exitCode ?? "killed"}`
          )}
        </span>
      </div>
      {run.output && <pre className="terminal__out">{run.output}</pre>}
    </div>
  );
}
