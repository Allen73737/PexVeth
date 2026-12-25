import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Play, Plus, RefreshCw, Save, Trash2, Workflow as WorkflowIcon } from "lucide-react";
import type { Workflow, WorkflowEdge, WorkflowGraph, WorkflowNode, WorkflowNodeType } from "@pexveth/api-contracts";
import { Button, Dialog, EmptyState, IconButton, Spinner, cx } from "@pexveth/shared-ui";
import { notify } from "../../stores/notifications";
import { useSession } from "../../stores/session";
import { workflowApi, workflowKeys } from "./api";
import { Canvas } from "./Canvas";
import { isTriggerType, newNode, NODE_W, STEP_KINDS, TEMPLATES } from "./catalog";
import { RunDetail, RunList } from "./Runs";
import { StepPanel } from "./StepPanel";

interface Draft {
  id: string | null;
  name: string;
  enabled: boolean;
  graph: WorkflowGraph;
}

const fromWorkflow = (w: Workflow): Draft => ({ id: w.id, name: w.name, enabled: w.enabled, graph: w.graph });
const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function WorkflowsWorkspace() {
  const status = useSession((s) => s.status);
  if (status === "restoring") return <div className="chat-empty"><Spinner label="Restoring session" /></div>;
  if (status !== "signed_in") {
    return (
      <div className="chat-empty">
        <EmptyState icon={<WorkflowIcon size={28} strokeWidth={1.5} />} title="Sign in to build workflows">
          Join triggers, AI, web requests and email into automations that run on their own.
        </EmptyState>
      </div>
    );
  }
  return <Workflows />;
}

function Workflows() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: workflowKeys.list, queryFn: workflowApi.list });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [tab, setTab] = useState<"edit" | "runs">("edit");
  const [choosing, setChoosing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);

  const workflows = useMemo(() => list.data?.workflows ?? [], [list.data]);
  // Open the first workflow once the list arrives.
  useEffect(() => {
    if (!draft && workflows[0]) setDraft(fromWorkflow(workflows[0]));
  }, [draft, workflows]);

  const runs = useQuery({
    queryKey: workflowKeys.runs(draft?.id ?? "none"),
    queryFn: () => workflowApi.runs(draft!.id!),
    enabled: !!draft?.id,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "running") ? 1500 : q.state.data?.some((r) => r.status === "waiting") ? 5000 : false),
  });

  const change = (fn: (d: Draft) => Draft) => {
    setDraft((d) => (d ? fn(d) : d));
    setDirty(true);
  };
  const setGraph = (fn: (g: WorkflowGraph) => WorkflowGraph) => change((d) => ({ ...d, graph: fn(d.graph) }));
  const open = (d: Draft) => {
    setDraft(d);
    setDirty(false);
    setSelectedStep(null);
    setRunId(null);
    setConfirmDelete(false);
  };

  const save = useMutation({
    mutationFn: async (d: Draft) => {
      const body = { name: d.name.trim() || "Untitled workflow", enabled: d.enabled, graph: d.graph };
      return d.id ? workflowApi.update(d.id, body) : workflowApi.create(body);
    },
    onSuccess: (w) => {
      open(fromWorkflow(w));
      notify({ tone: "success", title: "Saved", description: w.enabled ? describeOn(w) : "It runs only when you press Run." });
      return queryClient.invalidateQueries({ queryKey: workflowKeys.list });
    },
    onError: (e: Error) => notify({ tone: "error", title: "Couldn't save", description: e.message }),
  });
  const run = useMutation({
    mutationFn: (id: string) => workflowApi.run(id),
    onSuccess: (r) => {
      setTab("runs");
      setRunId(r.id);
      return queryClient.invalidateQueries({ queryKey: workflowKeys.runs(r.workflowId) });
    },
    onError: (e: Error) => notify({ tone: "error", title: "Couldn't start", description: e.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => workflowApi.remove(id),
    onSuccess: () => {
      setDraft(null);
      return queryClient.invalidateQueries({ queryKey: workflowKeys.list });
    },
  });

  if (list.isPending) return <div className="chat-empty"><Spinner label="Loading workflows" /></div>;
  if (list.isError) return <div className="chat-empty"><p className="callout callout--error">{list.error.message}</p></div>;
  if (!list.data.available) {
    return (
      <div className="chat-empty">
        <EmptyState icon={<WorkflowIcon size={28} strokeWidth={1.5} />} title="Workflows run in the desktop app">
          They call web addresses and send email as you, so they only run on your own PC.
        </EmptyState>
      </div>
    );
  }

  const selectedNode = draft?.graph.nodes.find((n) => n.id === selectedStep) ?? null;
  const runList = runs.data ?? [];
  const shownRun = tab === "runs" ? (runList.find((r) => r.id === runId) ?? runList[0]) : undefined;
  const addStep = (type: WorkflowNodeType) => {
    if (!draft) return;
    const right = Math.max(0, ...draft.graph.nodes.map((n) => n.x)) + NODE_W + 60;
    const from = selectedNode ?? draft.graph.nodes.at(-1);
    const node = newNode(type, draft.graph, { x: from ? from.x + NODE_W + 60 : right, y: from ? from.y : 160 });
    setGraph((g) => ({
      nodes: [...g.nodes, node],
      // Joined to the selected step when that's a plain step; a condition's branch is chosen by the user.
      edges: from && from.type !== "condition" ? [...g.edges, { from: from.id, to: node.id }] : g.edges,
    }));
    setSelectedStep(node.id);
  };
  const connect = (e: WorkflowEdge) =>
    setGraph((g) => (g.edges.some((x) => x.from === e.from && x.to === e.to && x.branch === e.branch) ? g : { ...g, edges: [...g.edges, e] }));
  const disconnect = (e: WorkflowEdge) => setGraph((g) => ({ ...g, edges: g.edges.filter((x) => !(x.from === e.from && x.to === e.to && x.branch === e.branch)) }));

  return (
    <div className="wf">
      <nav className="wf__list" aria-label="Workflows">
        <div className="wf__list-head">
          <h1 className="settings__heading">Workflows</h1>
          <IconButton label="New workflow" onClick={() => setChoosing(true)}>
            <Plus size={16} strokeWidth={1.7} />
          </IconButton>
        </div>
        {workflows.length === 0 && !draft && <p className="muted">Automations that run on their own: on a schedule, from a webhook, or when email arrives.</p>}
        <ul>
          {draft && !draft.id && (
            <li>
              <button type="button" className="wf__item" aria-current="page">
                <span className="wf__item-name">{draft.name || "Untitled workflow"}</span>
                <span className="muted">Not saved yet</span>
              </button>
            </li>
          )}
          {workflows.map((w) => (
            <li key={w.id}>
              <button
                type="button"
                className="wf__item"
                aria-current={draft?.id === w.id ? "page" : undefined}
                onClick={() => {
                  if (dirty && !window.confirm("Leave without saving your changes?")) return;
                  open(fromWorkflow(w));
                }}
              >
                <span className="wf__item-name">
                  <span className={cx("wf-dot", w.enabled && "wf-dot--on")} aria-hidden />
                  {w.name}
                </span>
                <span className="muted">{w.lastRun ? `Last run ${when.format(new Date(w.lastRun.startedAt))} · ${w.lastRun.status}` : w.enabled ? "On" : "Off"}</span>
              </button>
            </li>
          ))}
        </ul>
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setChoosing(true)}>
          New workflow
        </Button>
      </nav>

      {draft ? (
        <div className="wf__main">
          <div className="wf__bar">
            <label className="sr-only" htmlFor="wf-name">
              Workflow name
            </label>
            <input id="wf-name" className="input wf__name" value={draft.name} placeholder="Untitled workflow" onChange={(e) => change((d) => ({ ...d, name: e.target.value }))} />
            <label className="check wf__toggle">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => change((d) => ({ ...d, enabled: e.target.checked }))} /> On
            </label>
            <div className="segmented" role="tablist" aria-label="View">
              <button type="button" role="tab" aria-selected={tab === "edit"} className="segmented__option" onClick={() => setTab("edit")}>
                Editor
              </button>
              <button type="button" role="tab" aria-selected={tab === "runs"} className="segmented__option" disabled={!draft.id} onClick={() => setTab("runs")}>
                Runs{runList.some((r) => r.status === "waiting") ? " ·" : ""}
              </button>
            </div>
            <span className="wf__spacer" />
            {dirty && <span className="muted">Unsaved</span>}
            <Button icon={<Save size={14} />} disabled={save.isPending || (!dirty && !!draft.id)} onClick={() => save.mutate(draft)}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
            <Button variant="primary" icon={<Play size={14} />} disabled={!draft.id || dirty || run.isPending} title={dirty ? "Save first" : undefined} onClick={() => draft.id && run.mutate(draft.id)}>
              Run
            </Button>
            {draft.id &&
              (confirmDelete ? (
                <Button variant="danger" onClick={() => remove.mutate(draft.id!)}>
                  Delete with its runs
                </Button>
              ) : (
                <IconButton label="Delete workflow" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={15} strokeWidth={1.6} />
                </IconButton>
              ))}
          </div>
          {draft.id && draft.graph.nodes.some((n) => n.type === "trigger.webhook") && <HookAddress workflowId={draft.id} enabled={draft.enabled} />}

          <div className="wf__stage">
            {tab === "runs" && (
              <div className="wf__runs">
                <RunList runs={runList} selected={shownRun?.id ?? null} onSelect={setRunId} />
                {shownRun && <RunDetail run={shownRun} workflowId={draft.id!} />}
              </div>
            )}
            <Canvas
              graph={shownRun?.graph ?? draft.graph}
              selected={tab === "edit" ? selectedStep : null}
              onSelect={(id) => tab === "edit" && setSelectedStep(id)}
              onMove={(id, x, y) => tab === "edit" && setGraph((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, x, y } : n)) }))}
              onConnect={(e) => tab === "edit" && connect(e)}
              onRemoveEdge={(e) => tab === "edit" && disconnect(e)}
              steps={shownRun?.steps}
            />
            {tab === "edit" &&
              (selectedNode ? (
                <StepPanel
                  key={selectedNode.id}
                  node={selectedNode}
                  graph={draft.graph}
                  onChange={(n) => setGraph((g) => ({ ...g, nodes: g.nodes.map((x) => (x.id === n.id ? n : x)) }))}
                  onRemove={() => {
                    setGraph((g) => ({ nodes: g.nodes.filter((x) => x.id !== selectedNode.id), edges: g.edges.filter((e) => e.from !== selectedNode.id && e.to !== selectedNode.id) }));
                    setSelectedStep(null);
                  }}
                  onConnect={connect}
                  onRemoveEdge={disconnect}
                  onClose={() => setSelectedStep(null)}
                />
              ) : (
                <AddPanel graph={draft.graph} onAdd={addStep} onReplaceTrigger={(type) => setGraph((g) => replaceTrigger(g, type))} />
              ))}
          </div>
        </div>
      ) : (
        <div className="chat-empty">
          <EmptyState
            icon={<WorkflowIcon size={28} strokeWidth={1.5} />}
            title="Build your first workflow"
            actions={
              <Button variant="primary" onClick={() => setChoosing(true)}>
                New workflow
              </Button>
            }
          >
            Start from a template such as a morning inbox digest or a website watcher, or from a blank canvas.
          </EmptyState>
        </div>
      )}

      <Dialog open={choosing} onClose={() => setChoosing(false)} label="New workflow" size="wide">
        <div className="wf-templates">
          <h2 className="settings__title">New workflow</h2>
          <ul className="local-models__grid">
            {TEMPLATES.map((t) => (
              <li key={t.id} className="local-models__card">
                <div className="local-models__name">{t.name}</div>
                <small className="muted">{t.about}</small>
                <Button
                  size="sm"
                  onClick={() => {
                    if (dirty && !window.confirm("Leave without saving your changes?")) return;
                    open({ id: null, name: t.id === "blank" ? "" : t.name, enabled: false, graph: structuredClone(t.graph) });
                    setDirty(true);
                    setTab("edit");
                    setChoosing(false);
                  }}
                >
                  Use {t.id === "blank" ? "blank" : "this"}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </Dialog>
    </div>
  );
}

function describeOn(w: Workflow): string {
  if (w.triggerType === "schedule" && w.nextRunAt) return `Next run ${when.format(new Date(w.nextRunAt))}.`;
  if (w.triggerType === "email") return "It checks for new email every 5 minutes.";
  if (w.triggerType === "webhook") return "It runs whenever its address is called.";
  return "It runs when you press Run.";
}

/** Swaps the trigger, keeping its place and where it leads. */
function replaceTrigger(g: WorkflowGraph, type: WorkflowNodeType): WorkflowGraph {
  const old = g.nodes.find((n) => isTriggerType(n.type));
  const fresh = newNode(type, g, { x: old?.x ?? 60, y: old?.y ?? 160 });
  if (!old) return { ...g, nodes: [fresh, ...g.nodes] };
  const node = { ...fresh, id: old.id } as WorkflowNode;
  return { ...g, nodes: g.nodes.map((n) => (n.id === old.id ? node : n)) };
}

function AddPanel({ graph, onAdd, onReplaceTrigger }: { graph: WorkflowGraph; onAdd: (t: WorkflowNodeType) => void; onReplaceTrigger: (t: WorkflowNodeType) => void }) {
  const trigger = graph.nodes.find((n) => isTriggerType(n.type));
  const groups = ["Start", "Think", "Logic", "Act"] as const;
  return (
    <aside className="wf-panel" aria-label="Add steps">
      <p className="muted">Select a step to change it. New steps join the selected one, or the last.</p>
      {groups.map((g) => (
        <div key={g} className="wf-add">
          <span className="field__label">{g === "Start" ? "Starts when" : g}</span>
          <ul>
            {STEP_KINDS.filter((k) => k.group === g).map((k) => {
              const current = trigger?.type === k.type;
              return (
                <li key={k.type}>
                  <button
                    type="button"
                    className={cx("wf-add__item", current && "wf-add__item--current")}
                    disabled={current}
                    onClick={() => (g === "Start" ? onReplaceTrigger(k.type) : onAdd(k.type))}
                    aria-label={g === "Start" ? `Start: ${k.label}` : `Add ${k.label}`}
                  >
                    <k.icon size={15} strokeWidth={1.7} aria-hidden />
                    <span>
                      <span className="wf-add__label">{k.label}</span>
                      <small className="muted">{k.about}</small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </aside>
  );
}

function HookAddress({ workflowId, enabled }: { workflowId: string; enabled: boolean }) {
  const queryClient = useQueryClient();
  const hook = useQuery({ queryKey: ["workflows", workflowId, "hook"], queryFn: () => workflowApi.hook(workflowId) });
  const renew = useMutation({ mutationFn: () => workflowApi.hook(workflowId, true), onSuccess: (url) => queryClient.setQueryData(["workflows", workflowId, "hook"], url) });
  return (
    <div className="wf-hook">
      <span className="field__label">Webhook address</span>
      <code className="pv-selectable wf-hook__url">{hook.data ?? "…"}</code>
      <IconButton label="Copy webhook address" onClick={() => hook.data && void navigator.clipboard?.writeText(hook.data).then(() => notify({ tone: "success", title: "Copied" }))}>
        <Copy size={14} strokeWidth={1.6} />
      </IconButton>
      <IconButton label="Make a new address" onClick={() => renew.mutate()}>
        <RefreshCw size={14} strokeWidth={1.6} />
      </IconButton>
      <small className="muted">{enabled ? "POST or GET to it from this PC. Keep it secret: anyone with it can start this workflow." : "Turn the workflow on and save for the address to work."}</small>
    </div>
  );
}
