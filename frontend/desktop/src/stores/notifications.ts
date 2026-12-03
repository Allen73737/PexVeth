import { create } from "zustand";

export type NotificationTone = "info" | "success" | "warning" | "error";

export interface AppNotification {
  id: number;
  tone: NotificationTone;
  title: string;
  description?: string;
  /** Milliseconds before auto-dismiss; null keeps it until dismissed. Errors stay by default. */
  durationMs: number | null;
}

const MAX_VISIBLE = 4;
const DEFAULT_DURATION: Record<NotificationTone, number | null> = {
  info: 5000,
  success: 4000,
  warning: 8000,
  error: null,
};

interface NotificationState {
  items: AppNotification[];
  notify: (n: { tone?: NotificationTone; title: string; description?: string; durationMs?: number | null }) => number;
  dismiss: (id: number) => void;
}

let nextId = 1;

export const useNotifications = create<NotificationState>()((set) => ({
  items: [],
  notify: ({ tone = "info", title, description, durationMs }) => {
    const id = nextId++;
    const item: AppNotification = {
      id,
      tone,
      title,
      ...(description ? { description } : {}),
      durationMs: durationMs === undefined ? DEFAULT_DURATION[tone] : durationMs,
    };
    set((s) => ({ items: [...s.items, item].slice(-MAX_VISIBLE) }));
    return id;
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((n) => n.id !== id) })),
}));

/** Convenience for non-React code. */
export const notify = (n: Parameters<NotificationState["notify"]>[0]) => useNotifications.getState().notify(n);
