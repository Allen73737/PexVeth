import { useEffect, useRef } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { useNotifications, type AppNotification, type NotificationTone } from "../stores/notifications";

const ICONS: Record<NotificationTone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
};

/** Bottom-right notification stack. Errors are announced assertively, everything else politely. */
export function Toaster() {
  const items = useNotifications((s) => s.items);
  return (
    <div className="toaster" aria-label="Notifications">
      <div aria-live="polite" className="toaster__region">
        {items.filter((n) => n.tone !== "error").map((n) => <Toast key={n.id} item={n} />)}
      </div>
      <div aria-live="assertive" className="toaster__region">
        {items.filter((n) => n.tone === "error").map((n) => <Toast key={n.id} item={n} />)}
      </div>
    </div>
  );
}

function Toast({ item }: { item: AppNotification }) {
  const dismiss = useNotifications((s) => s.dismiss);
  const remaining = useRef(item.durationMs);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const start = () => {
    if (remaining.current == null || timer.current !== undefined) return;
    started.current = Date.now();
    timer.current = setTimeout(() => dismiss(item.id), remaining.current);
  };
  const pause = () => {
    if (remaining.current == null || timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    remaining.current = Math.max(0, remaining.current - (Date.now() - started.current));
  };

  useEffect(() => {
    start();
    return () => {
      // Reset so a re-run of this effect (React StrictMode mounts twice) starts a fresh timer.
      clearTimeout(timer.current);
      timer.current = undefined;
    };
    // Timer is driven by refs; it starts once per toast.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const Icon = ICONS[item.tone];
  return (
    <div
      className={`toast toast--${item.tone}`}
      role={item.tone === "error" ? "alert" : "status"}
      onMouseEnter={pause}
      onMouseLeave={start}
      onFocus={pause}
      onBlur={start}
    >
      <Icon className="toast__icon" size={16} strokeWidth={1.75} aria-hidden />
      <div className="toast__body">
        <p className="toast__title">{item.title}</p>
        {item.description && <p className="toast__description">{item.description}</p>}
      </div>
      <button type="button" className="toast__close" aria-label="Dismiss notification" onClick={() => dismiss(item.id)}>
        <X size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}
