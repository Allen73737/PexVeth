import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

export interface SplitPaneProps {
  /** The resizable side panel. */
  side: ReactNode;
  /** The main content, which takes the remaining space. */
  children: ReactNode;
  /** Where the side panel sits. */
  placement?: "start" | "end";
  /** Size of the side panel in px. Controlled. */
  size: number;
  onSizeChange: (size: number) => void;
  min?: number;
  max?: number;
  /** Accessible name for the separator, e.g. "Resize conversation list". */
  label: string;
  /** When true, the side panel is not rendered. */
  collapsed?: boolean;
}

const KEY_STEP = 16;

export function clampSize(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

/**
 * Two-pane horizontal layout with a draggable, keyboard-operable separator
 * (WAI-ARIA window splitter pattern: arrows move, Home/End jump to the limits).
 */
export function SplitPane({
  side,
  children,
  placement = "start",
  size,
  onSizeChange,
  min = 180,
  max = 560,
  label,
  collapsed = false,
}: SplitPaneProps) {
  const drag = useRef<{ startX: number; startSize: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const direction = placement === "start" ? 1 : -1;

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { startX: e.clientX, startSize: size };
      setDragging(true);
    },
    [size],
  );

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!drag.current) return;
      const delta = (e.clientX - drag.current.startX) * direction;
      onSizeChange(clampSize(drag.current.startSize + delta, min, max));
    },
    [direction, max, min, onSizeChange],
  );

  const endDrag = useCallback(() => {
    drag.current = null;
    setDragging(false);
  }, []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const grow = placement === "start" ? "ArrowRight" : "ArrowLeft";
      const shrink = placement === "start" ? "ArrowLeft" : "ArrowRight";
      let next: number | null = null;
      if (e.key === grow) next = size + KEY_STEP;
      else if (e.key === shrink) next = size - KEY_STEP;
      else if (e.key === "Home") next = min;
      else if (e.key === "End") next = max;
      if (next === null) return;
      e.preventDefault();
      onSizeChange(clampSize(next, min, max));
    },
    [max, min, onSizeChange, placement, size],
  );

  const panel = collapsed ? null : (
    <div className="pv-split__side" style={{ width: size }}>
      {side}
    </div>
  );
  const separator = collapsed ? null : (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className="pv-split__handle"
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    />
  );

  return (
    <div className="pv-split" data-dragging={dragging || undefined}>
      {placement === "start" && panel}
      {placement === "start" && separator}
      <div className="pv-split__main">{children}</div>
      {placement === "end" && separator}
      {placement === "end" && panel}
    </div>
  );
}
