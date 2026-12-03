import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export interface StreamingReply {
  conversationId: string;
  /** The text the user sent, shown immediately (null when regenerating). */
  userText: string | null;
  /** Server id of the stored user message, from the stream's "saved" event. */
  userMessageId: string | null;
  text: string;
  /** Model currently answering, from the server's route events. */
  model: string | null;
  modelName: string | null;
  fallback: boolean;
  retrying: string | null;
  error: { message: string; retryable: boolean } | null;
  controller: AbortController;
  /** When editing: the stored message being replaced. It and everything after it are hidden while streaming. */
  replacesFrom?: string;
}

interface ChatState {
  activeId: string | null;
  /** "auto" or a model ref. Remembered between launches. */
  modelRef: string;
  /** Paid models are never used unless the user turns this on. */
  allowPaid: boolean;
  sidebarWidth: number;
  streaming: StreamingReply | null;
  /** Unsent composer text. Transient: never persisted. */
  draft: string;
  setDraft: (draft: string) => void;
  setActive: (id: string | null) => void;
  setModel: (ref: string) => void;
  setAllowPaid: (allow: boolean) => void;
  setSidebarWidth: (w: number) => void;
  startStream: (
    s: Omit<StreamingReply, "text" | "model" | "modelName" | "fallback" | "retrying" | "error" | "userMessageId">,
  ) => void;
  patchStream: (patch: Partial<StreamingReply>) => void;
  appendText: (text: string) => void;
  endStream: () => void;
}

export const useChat = create<ChatState>()(
  persist(
    (set) => ({
      activeId: null,
      modelRef: "auto",
      allowPaid: false,
      draft: "",
      setDraft: (draft) => set({ draft }),
      sidebarWidth: 300,
      streaming: null,
      setActive: (activeId) => set({ activeId }),
      setModel: (modelRef) => set({ modelRef }),
      setAllowPaid: (allowPaid) => set({ allowPaid }),
      setSidebarWidth: (sidebarWidth) => set({ sidebarWidth }),
      startStream: (s) =>
        set({ streaming: { ...s, userMessageId: null, text: "", model: null, modelName: null, fallback: false, retrying: null, error: null } }),
      patchStream: (patch) => set((st) => (st.streaming ? { streaming: { ...st.streaming, ...patch } } : {})),
      appendText: (text) =>
        set((st) => (st.streaming ? { streaming: { ...st.streaming, text: st.streaming.text + text, retrying: null } } : {})),
      endStream: () => set({ streaming: null }),
    }),
    {
      name: "pexveth.chat",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ activeId, modelRef, allowPaid, sidebarWidth }) => ({ activeId, modelRef, allowPaid, sidebarWidth }),
    },
  ),
);
