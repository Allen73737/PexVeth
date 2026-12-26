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
    const branches = BRANCHES[from.type];
    if (!branches && e.branch) throw bad(`${from.name} has only one way on.`);
    if (branches && !branches.includes(e.branch ?? "")) throw bad(from.type === "each" ? `Say whether ${from.name} leads there for each item or afterwards.` : `Say whether ${from.name} leads on Yes or No.`);
    const id = `${e.from}>${e.to}>${e.branch ?? ""}`;
    if (seen.has(id)) throw bad("The same connection is there twice.");
    seen.add(id);
  }
  order(graph); // throws on a loop
  checkRepeats(graph);
}

const BRANCHES: Partial<Record<WorkflowNode["type"], string[]>> = { condition: ["true", "false"], each: ["each", "done"] };

/** Every step reachable from these edges. */
function reach(graph: WorkflowGraph, edges: WorkflowEdge[]): Set<string> {
  const found = new Set<string>();
  const todo = edges.map((e) => e.to);
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (found.has(id)) continue;
    found.add(id);
    todo.push(...graph.edges.filter((e) => e.from === id).map((e) => e.to));
  }
  return found;
}

/** The steps a repeat does for each item. */
export const bodyOf = (graph: WorkflowGraph, each: WorkflowNode): Set<string> => reach(graph, graph.edges.filter((e) => e.from === each.id && e.branch === "each"));

/** A repeat's steps must be its own: entered only through it, never paused, and not part of what comes after. */
function checkRepeats(graph: WorkflowGraph): void {
  for (const each of graph.nodes.filter((n) => n.type === "each")) {
    const body = bodyOf(graph, each);
    const after = reach(graph, graph.edges.filter((e) => e.from === each.id && e.branch === "done"));
    for (const n of graph.nodes.filter((x) => body.has(x.id))) {
      const bad = (m: string) => new AppError("validation_failed", m);
      if (after.has(n.id)) throw bad(`${n.name} can't be both inside ${each.name} and after it.`);
      if (n.type === "each") throw bad(`A repeat can't be inside another. Move ${n.name} out of ${each.name}.`);
      if (n.type === "approval" || n.type === "wait") throw bad(`${n.name} can't be inside ${each.name}: a repeat doesn't pause. Put it before or after.`);
      const stray = edgesInto(graph, n.id).find((e) => e.from !== each.id && !body.has(e.from));
      if (stray) throw bad(`${n.name} is inside ${each.name}, so nothing outside can lead to it.`);
    }
  }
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
