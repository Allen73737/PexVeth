import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { WorkflowEdge, WorkflowGraph, WorkflowStep } from "@pexveth/api-contracts";
import { cx } from "@pexveth/shared-ui";
import { isTriggerType, kindOf, NODE_H, NODE_W } from "./catalog";

interface Props {
  graph: WorkflowGraph;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMove: (id: string, x: number, y: number) => void;
  onConnect: (edge: WorkflowEdge) => void;
  onRemoveEdge: (edge: WorkflowEdge) => void;
  /** Step results of the run being looked at, to colour the steps. */
  steps?: WorkflowStep[] | undefined;
}

type Drag =
  | { kind: "node"; id: string; dx: number; dy: number }
  | { kind: "pan"; sx: number; sy: number; px: number; py: number }
  | { kind: "wire"; from: string; branch?: "true" | "false"; x: number; y: number };

/** Where a step's outgoing wire starts: the right edge, or the Yes / No dots of a condition. */
function portOut(graph: WorkflowGraph, id: string, branch?: string) {
  const n = graph.nodes.find((x) => x.id === id)!;
  return { x: n.x + NODE_W, y: n.y + (branch === "true" ? NODE_H * 0.35 : branch === "false" ? NODE_H * 0.72 : NODE_H / 2) };
}
const portIn = (graph: WorkflowGraph, id: string) => {
  const n = graph.nodes.find((x) => x.id === id)!;
  return { x: n.x, y: n.y + NODE_H / 2 };
};
const curve = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const bend = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`;
};

/** The workflow drawn as steps and wires. Drag a step to move it, drag from a dot to connect, drag the background to pan. */
export function Canvas({ graph, selected, onSelect, onMove, onConnect, onRemoveEdge, steps }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const status = new Map((steps ?? []).map((s) => [s.nodeId, s.status]));

  const toCanvas = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - pan.x) / zoom, y: (e.clientY - r.top - pan.y) / zoom };
  };

  const down = (e: ReactPointerEvent, next: Drag) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setDrag(next);
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag) return;
    if (drag.kind === "pan") setPan({ x: drag.px + e.clientX - drag.sx, y: drag.py + e.clientY - drag.sy });
    else if (drag.kind === "node") {
      const p = toCanvas(e);
      onMove(drag.id, Math.round((p.x - drag.dx) / 10) * 10, Math.round((p.y - drag.dy) / 10) * 10);
    } else setDrag({ ...drag, ...toCanvas(e) });
  };
  const up = (e: ReactPointerEvent) => {
    if (drag?.kind === "wire") {
      // The step under the pointer, found from the drop point.
      const p = toCanvas(e);
      const target = graph.nodes.find((n) => p.x >= n.x - 12 && p.x <= n.x + NODE_W && p.y >= n.y - 12 && p.y <= n.y + NODE_H + 12);
      if (target && target.id !== drag.from && !isTriggerType(target.type)) onConnect({ from: drag.from, to: target.id, ...(drag.branch ? { branch: drag.branch } : {}) });
    }
    setDrag(null);
  };

  const edgeId = (e: WorkflowEdge) => `${e.from}>${e.to}>${e.branch ?? ""}`;

  return (
    <div
      ref={box}
      className={cx("wf-canvas", drag?.kind === "pan" && "wf-canvas--panning")}
      onPointerDown={(e) => {
        onSelect(null);
        down(e, { kind: "pan", sx: e.clientX, sy: e.clientY, px: pan.x, py: pan.y });
      }}
      onPointerMove={move}
      onPointerUp={up}
      onWheel={(e) => setZoom((z) => Math.min(1.6, Math.max(0.4, z * (e.deltaY < 0 ? 1.1 : 0.9))))}
      style={{ backgroundPosition: `${pan.x}px ${pan.y}px`, backgroundSize: `${24 * zoom}px ${24 * zoom}px` }}
    >
      <div className="wf-canvas__world" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        <svg className="wf-canvas__wires" aria-hidden width="4000" height="3000">
          {graph.edges.map((e) => {
            const id = edgeId(e);
            const d = curve(portOut(graph, e.from, e.branch), portIn(graph, e.to));
            return (
              <g key={id} onPointerEnter={() => setHoverEdge(id)} onPointerLeave={() => setHoverEdge(null)}>
                <path d={d} className="wf-wire__hit" onPointerDown={(ev) => ev.stopPropagation()} onDoubleClick={() => onRemoveEdge(e)} />
                <path d={d} className={cx("wf-wire", e.branch === "false" && "wf-wire--no", hoverEdge === id && "wf-wire--hover")} />
              </g>
            );
          })}
          {drag?.kind === "wire" && <path d={curve(portOut(graph, drag.from, drag.branch), drag)} className="wf-wire wf-wire--draft" />}
        </svg>
        {graph.nodes.map((n) => {
          const kind = kindOf(n.type);
          const Icon = kind.icon;
          const st = status.get(n.id);
          return (
            <div
              key={n.id}
              className={cx("wf-node", isTriggerType(n.type) && "wf-node--trigger", selected === n.id && "wf-node--selected", st && `wf-node--${st}`)}
              style={{ left: n.x, top: n.y, width: NODE_W, height: NODE_H }}
              onPointerDown={(e) => {
                onSelect(n.id);
                const p = toCanvas(e);
                down(e, { kind: "node", id: n.id, dx: p.x - n.x, dy: p.y - n.y });
              }}
            >
              {!isTriggerType(n.type) && <span className="wf-port wf-port--in" aria-hidden />}
              <button type="button" className="wf-node__body" onClick={() => onSelect(n.id)} aria-label={`${n.name}, ${kind.label}${st ? `, ${st}` : ""}`} aria-pressed={selected === n.id}>
                <span className="wf-node__icon">
                  <Icon size={16} strokeWidth={1.7} />
                </span>
                <span className="wf-node__text">
                  <span className="wf-node__name">{n.name}</span>
                  <span className="wf-node__kind">{kind.label}</span>
                </span>
              </button>
              {n.type === "condition" ? (
                <>
                  <span className="wf-port wf-port--out wf-port--yes" title="Yes: drag to the next step" onPointerDown={(e) => down(e, { kind: "wire", from: n.id, branch: "true", ...toCanvas(e) })} />
                  <span className="wf-port__label wf-port__label--yes">Yes</span>
                  <span className="wf-port wf-port--out wf-port--no" title="No: drag to the next step" onPointerDown={(e) => down(e, { kind: "wire", from: n.id, branch: "false", ...toCanvas(e) })} />
                  <span className="wf-port__label wf-port__label--no">No</span>
                </>
              ) : (
                <span className="wf-port wf-port--out" title="Drag to the next step" onPointerDown={(e) => down(e, { kind: "wire", from: n.id, ...toCanvas(e) })} />
              )}
            </div>
          );
        })}
      </div>
      <div className="wf-canvas__hint" aria-hidden>
        Drag a dot to connect · double-click a wire to remove it · scroll to zoom
      </div>
    </div>
  );
}
