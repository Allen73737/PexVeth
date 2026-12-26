import "./components.css";
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md";
  icon?: ReactNode;
}

export function Button({ variant = "secondary", size = "md", icon, children, type = "button", className, ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx("pv-btn", className)} data-variant={variant} data-size={size} {...rest}>
      {icon}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: icon-only controls must have an accessible name. */
  label: string;
}

export function IconButton({ label, children, type = "button", className, ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} title={label} className={cx("pv-icon-btn", className)} {...rest}>
      {children}
    </button>
  );
}

/** Renders a shortcut like "Ctrl+K" as individual keycaps. */
export function Kbd({ keys }: { keys: string }) {
  return (
    <span className="pv-kbd" aria-label={keys}>
      {keys.split("+").map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

export type StatusTone = "ok" | "warning" | "error" | "neutral";

export function StatusDot({ tone, label }: { tone: StatusTone; label: string }) {
  return <span className="pv-status-dot" data-tone={tone} role="img" aria-label={label} />;
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return <span className="pv-spinner" role="status" aria-label={label} />;
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}

export function EmptyState({ icon, title, children, actions }: EmptyStateProps) {
  return (
    <section className="pv-empty">
      {icon && <div className="pv-empty__icon">{icon}</div>}
      <h2 className="pv-empty__title">{title}</h2>
      {children && <div className="pv-empty__body">{children}</div>}
      {actions}
    </section>
  );
}

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  /** `wide` for browsers and tables; default sizes to the content. */
  size?: "auto" | "wide";
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Elements Tab can reach inside a container, in order. Hidden inputs and disabled controls are skipped. */
export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.hidden && el.getAttribute("aria-hidden") !== "true");
}

/**
 * Modal dialog: closes on Escape and scrim click, keeps Tab inside itself, focuses its first control
 * (unless something inside already took focus), and restores focus to the opener.
 */
export function Dialog({ open, onClose, label, children, size = "auto" }: DialogProps) {
  const opener = useRef<Element | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const el = box.current;
    if (el && !el.contains(document.activeElement)) (focusableWithin(el)[0] ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !box.current) return;
      const items = focusableWithin(box.current);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const inside = box.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  // On its own in the page: inside the form of whatever opened it, Enter in a field would send that form.
  return createPortal(
    <div className="pv-dialog-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()} onSubmit={(e) => e.stopPropagation()}>
      <div ref={box} tabIndex={-1} className={cx("pv-dialog", size === "wide" && "pv-dialog--wide")} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export { SplitPane, clampSize, type SplitPaneProps } from "./SplitPane";
