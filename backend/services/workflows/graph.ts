import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from "@pexveth/api-contracts";
import { AppError } from "../../core/errors";

export const isTrigger = (n: WorkflowNode) => n.type.startsWith("trigger.");

/** The one trigger a workflow starts from. */
export function triggerOf(graph: WorkflowGraph): WorkflowNode {
  const t = graph.nodes.find(isTrigger);
  if (!t) throw new AppError("validation_failed", "A workflow needs a trigger.");
  return t;
}

export function triggerType(graph: WorkflowGraph): "manual" | "schedule" | "webhook" | "email" {
  return triggerOf(graph).type.slice("trigger.".length) as "manual" | "schedule" | "webhook" | "email";
}

/** Checks the shape the canvas can't: one trigger, unique keys, real edges, branches only from conditions, no loops. */
export function checkGraph(graph: WorkflowGraph): void {
  const bad = (m: string) => new AppError("validation_failed", m);
  const triggers = graph.nodes.filter(isTrigger);
  if (triggers.length !== 1) throw bad("A workflow needs exactly one trigger.");
  const byId = new Map<string, WorkflowNode>();
  const keys = new Set<string>();
  for (const n of graph.nodes) {
    if (byId.has(n.id)) throw bad("Two steps have the same id.");
    if (n.key === "trigger" && !isTrigger(n)) throw bad(`"trigger" is kept for the trigger's own data; rename ${n.name}.`);
    if (keys.has(n.key)) throw bad(`Two steps are called ${n.key}. Each needs its own name.`);
    byId.set(n.id, n);
    keys.add(n.key);
  }
  const seen = new Set<string>();
  for (const e of graph.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to) throw bad("A connection points at a step that isn't there.");
    if (isTrigger(to)) throw bad("Nothing can lead into the trigger.");
    if (e.from === e.to) throw bad(`${from.name} can't lead to itself.`);
    if ((from.type === "condition") !== (e.branch !== undefined)) throw bad(from.type === "condition" ? `Say whether ${from.name} leads on Yes or No.` : "Only a condition has Yes and No.");
    const id = `${e.from}>${e.to}>${e.branch ?? ""}`;
    if (seen.has(id)) throw bad("The same connection is there twice.");
    seen.add(id);
  }
  order(graph); // throws on a loop
}

/** Steps in an order where every step comes after the ones leading to it. */
export function order(graph: WorkflowGraph): WorkflowNode[] {
  const incoming = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges) incoming.set(e.to, (incoming.get(e.to) ?? 0) + 1);
  // Ties keep the canvas order: top to bottom, then left to right.
  const pending = graph.nodes.filter((n) => incoming.get(n.id) === 0).sort((a, b) => a.y - b.y || a.x - b.x);
  const out: WorkflowNode[] = [];
  while (pending.length) {
    const n = pending.shift()!;
    out.push(n);
    for (const e of graph.edges.filter((x) => x.from === n.id)) {
      const left = (incoming.get(e.to) ?? 0) - 1;
      incoming.set(e.to, left);
      if (left === 0) pending.push(graph.nodes.find((x) => x.id === e.to)!);
    }
  }
  if (out.length !== graph.nodes.length) throw new AppError("validation_failed", "The steps go round in a loop. Remove one connection.");
  return out;
}

export const edgesInto = (graph: WorkflowGraph, id: string): WorkflowEdge[] => graph.edges.filter((e) => e.to === id);
