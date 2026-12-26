import { useState } from "react";
import { Bot, FileCode2, Play, RotateCcw, Square, TerminalSquare } from "lucide-react";
import { Button, EmptyState, IconButton } from "@pexveth/shared-ui";
import { useLayout } from "../../stores/layout";
import { useAssistant, type ActivityEntry } from "../studio/assistant-store";
import { diffLines, withContext } from "../studio/diff";
import { killProcess } from "../studio/native";
import { useStudio } from "../studio/store";
import { closeTerminal, useTerminals } from "../studio/terminals";

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * Agent control centre: what the Studio assistant is doing and has done in this session.
 * Every entry here was explicitly approved by the user; applied edits keep a checkpoint and can
 * be undone while the file is unchanged since.
 */
export function StudioActivity() {
  const activity = useAssistant((s) => s.activity);
  const runs = useStudio((s) => s.runs);
  const root = useStudio((s) => s.root);
  const running = runs.filter((r) => r.running);
  const sessions = useTerminals((s) => s.sessions).filter((t) => t.exitCode === null);
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="hub agents">
      <h1 className="hub__title">Studio activity</h1>
      <p className="hub__lede">
        What the Studio assistant did, and the terminals and AI tools you started. It asks before each edit and
        command unless you chose otherwise in Studio, runs commands only in folders you trust, and every edit can be undone.
      </p>

      <section className="hub__panel" aria-labelledby="agents-running">
        <div className="hub__panel-head">
          <h2 id="agents-running" className="settings__subtitle">
            Running now
          </h2>
        </div>
        {running.length + sessions.length === 0 ? (
          <p className="muted">No commands or AI tools are running{root ? ` in ${root.name}` : ""}.</p>
        ) : (
          <ul className="agents__list">
            {sessions.map((t) => (
              <li key={`t${t.id}`} className="agents__item">
                <TerminalSquare size={14} strokeWidth={1.6} aria-hidden className="agents__icon" />
                <div className="agents__body">
                  <code className="agents__target">{t.title}</code>
                  <p className="agents__meta">
                    {t.tool ? "AI tool, with its own permission rules" : "Terminal"} in {t.rootName} · since {time(t.startedAt)}
                  </p>
                </div>
                <IconButton label={`Stop ${t.title}`} onClick={() => void closeTerminal(t.id)}>
                  <Square size={12} strokeWidth={2} />
                </IconButton>
              </li>
            ))}
            {running.map((r) => (
              <li key={r.id} className="agents__item">
                <Play size={14} strokeWidth={1.6} aria-hidden className="agents__icon" />
                <div className="agents__body">
                  <code className="agents__target">{r.command}</code>
                  <p className="agents__meta">
                    {r.origin === "assistant" ? "Proposed by the assistant" : "Started by you"} · since {time(r.startedAt)}
                  </p>
                </div>
                <IconButton label={`Stop ${r.command}`} onClick={() => void killProcess(r.id)}>
                  <Square size={12} strokeWidth={2} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="hub__panel" aria-labelledby="agents-history">
        <div className="hub__panel-head">
          <h2 id="agents-history" className="settings__subtitle">
            Changes and commands
          </h2>
        </div>
        {activity.length === 0 ? (
          <EmptyState
            icon={<Bot size={22} strokeWidth={1.5} />}
            title="No assistant activity yet"
            actions={
              <Button variant="primary" onClick={() => useLayout.getState().setActiveWorkspace("studio")}>
                Open Studio
              </Button>
            }
          >
            Open a folder in Studio and ask the assistant, in Agent mode, for a change. Approved edits and commands appear
            here, with undo for edits.
          </EmptyState>
        ) : (
          <ul className="agents__list">
            {activity.map((a) => (
              <ActivityRow key={a.id} entry={a} open={open === a.id} onToggle={() => setOpen(open === a.id ? null : a.id)} />
            ))}
          </ul>
        )}
        <p className="muted agents__note">
          This log and its undo checkpoints live in memory for this session only; file contents are never stored or uploaded.
        </p>
      </section>
    </div>
  );
}

function ActivityRow({ entry, open, onToggle }: { entry: ActivityEntry; open: boolean; onToggle: () => void }) {
  const isEdit = entry.kind === "apply";
  const label = { applied: "Applied", undone: "Undone", ran: "Ran", failed: "Failed to start" }[entry.status];
  return (
    <li className="agents__item agents__item--block">
      <div className="agents__row">
        {isEdit ? <FileCode2 size={14} strokeWidth={1.6} aria-hidden className="agents__icon" /> : <Play size={14} strokeWidth={1.6} aria-hidden className="agents__icon" />}
        <div className="agents__body">
          <code className="agents__target">{entry.target}</code>
          <p className="agents__meta">
            {entry.workspace} · {time(entry.at)} · {isEdit && entry.before === null ? "new file" : isEdit ? "edit" : "command"}
          </p>
        </div>
        <span className={entry.status === "applied" || entry.status === "ran" ? "badge" : "badge badge--muted"}>{label}</span>
        {isEdit && (
          <Button size="sm" variant="ghost" onClick={onToggle} aria-expanded={open}>
            {open ? "Hide diff" : "Diff"}
          </Button>
        )}
        {isEdit && entry.status === "applied" && (
          <Button size="sm" icon={<RotateCcw size={12} />} onClick={() => void useAssistant.getState().undo(entry.id)}>
            Undo
          </Button>
        )}
      </div>
      {open && isEdit && (
        <pre className="diff diff--compact pv-selectable">
          {withContext(diffLines(entry.before ?? "", entry.after ?? ""), 3).map((l, i) =>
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
      )}
    </li>
  );
}
