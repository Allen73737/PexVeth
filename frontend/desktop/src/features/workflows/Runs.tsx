import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, CircleSlash, Hourglass, Loader, Square, X } from "lucide-react";
import type { WorkflowRun } from "@pexveth/api-contracts";
import { Button, cx } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { workflowApi, workflowKeys } from "./api";
import { kindOf } from "./catalog";

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const STATUS: Record<WorkflowRun["status"], string> = { running: "Running", waiting: "Waiting for you", succeeded: "Done", failed: "Failed", cancelled: "Stopped" };
const TRIGGER: Record<WorkflowRun["trigger"], string> = { manual: "by hand", schedule: "on schedule", webhook: "by webhook", email: "by new email" };

export function RunList({ runs, selected, onSelect }: { runs: WorkflowRun[]; selected: string | null; onSelect: (id: string) => void }) {
  if (!runs.length) return <p className="muted wf-runs__empty">No runs yet. Press Run, or turn the workflow on.</p>;
  return (
    <ul className="wf-runs" aria-label="Runs">
      {runs.map((r) => (
        <li key={r.id}>
          <button type="button" className="wf-runs__item" aria-current={selected === r.id ? "true" : undefined} onClick={() => onSelect(r.id)}>
            <span className={cx("wf-status", `wf-status--${r.status}`)}>{STATUS[r.status]}</span>
            <span className="muted">
              {when.format(new Date(r.startedAt))} · {TRIGGER[r.trigger]}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** One run, step by step, with the question it is waiting on. */
export function RunDetail({ run, workflowId }: { run: WorkflowRun; workflowId: string }) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: workflowKeys.runs(workflowId) });
  const decide = useMutation({
    mutationFn: (approve: boolean) => workflowApi.decide(run.id, approve),
    onSuccess: refresh,
    onError: (e: Error) => notify({ tone: "error", title: "Couldn't answer", description: e.message }),
  });
  const cancel = useMutation({ mutationFn: () => workflowApi.cancel(run.id), onSuccess: refresh });
  const byNode = new Map(run.graph.nodes.map((n) => [n.id, n]));
  const waiting = run.steps.find((s) => s.status === "waiting" && s.ask);

  return (
    <section className="wf-run" aria-label="Run details">
      <header className="wf-run__head">
        <span className={cx("wf-status", `wf-status--${run.status}`)}>{STATUS[run.status]}</span>
        <span className="muted">
          Started {when.format(new Date(run.startedAt))} {TRIGGER[run.trigger]}
          {run.resumeAt && ` · carries on at ${when.format(new Date(run.resumeAt))}`}
        </span>
        {(run.status === "running" || run.status === "waiting") && (
          <Button size="sm" variant="ghost" icon={<Square size={12} />} disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Stop
          </Button>
        )}
      </header>
      {run.error && <p className="auth__error">{run.error}</p>}

      {waiting && run.status === "waiting" && (
        <div className="wf-ask" role="alert">
          <span className="field__label">{byNode.get(waiting.nodeId)?.name} is asking</span>
          <pre className="wf-ask__text pv-selectable">{waiting.ask}</pre>
          <div className="button-row">
            <Button variant="primary" icon={<Check size={14} />} disabled={decide.isPending} onClick={() => decide.mutate(true)}>
              {byNode.get(waiting.nodeId)?.type === "email.send" ? "Send" : "Approve"}
            </Button>
            <Button variant="ghost" icon={<X size={14} />} disabled={decide.isPending} onClick={() => decide.mutate(false)}>
              Don't
            </Button>
          </div>
        </div>
      )}

      <ol className="wf-run__steps">
        {run.steps.map((s) => {
          const n = byNode.get(s.nodeId);
          const Icon = s.status === "succeeded" ? Check : s.status === "failed" ? X : s.status === "waiting" ? Hourglass : s.status === "skipped" ? CircleSlash : Loader;
          return (
            <li key={s.nodeId} className={cx("wf-run__step", `wf-run__step--${s.status}`)}>
              <Icon size={14} strokeWidth={1.8} aria-hidden />
              <div className="wf-run__body">
                <span>
                  <strong>{n?.name ?? s.nodeId}</strong> <span className="muted">{n ? kindOf(n.type).label : ""} · {s.status}</span>
                </span>
                {s.error && <span className="auth__error">{s.error}</span>}
                {s.output !== undefined && s.output !== null && s.status !== "waiting" && (
                  <details>
                    <summary>Result</summary>
                    <pre className="wf-run__output pv-selectable">{show(s.output)}</pre>
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
