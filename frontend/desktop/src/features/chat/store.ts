import { create } from "zustand";
import type { ReasoningEffort } from "@pexveth/api-contracts";
import type { ToolCardData } from "./ToolCards";
import { createJSONStorage, persist } from "zustand/middleware";

export interface StreamingReply {
  conversationId: string;
  /** The text the user sent, shown immediately (null when regenerating). */
  userText: string | null;
  /** Server id of the stored user message, from the stream's "saved" event. */
  userMessageId: string | null;
  text: string;
  /** Chain-of-thought reasoning streamed separately from the final answer. */
  reasoning: string;
  /** Model currently answering, from the server's route events. */
  model: string | null;
  modelName: string | null;
  fallback: boolean;
  retrying: string | null;
  error: { message: string; retryable: boolean } | null;
  controller: AbortController;
  /** When editing: the stored message being replaced. It and everything after it are hidden while streaming. */
  replacesFrom?: string;
  /** Agent mode: tool calls made during this reply, with their live state. */
  tools: ToolCardData[];
  /** Project files whose excerpts were added to this reply. */
  sources?: string[];
  /** Research: what it is doing now. */
  researching?: string | null;
  citations?: { n: number; title: string; url: string }[];
  /** Images sent with the message, shown until the stored message arrives. */
  userImages?: string[];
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
  /** Agent mode: the assistant may use tools. Remembered between launches. */
  toolsEnabled: boolean;
  setToolsEnabled: (on: boolean) => void;
  /** Search the web first and cite sources. Remembered between launches. */
  researchEnabled: boolean;
  setResearchEnabled: (on: boolean) => void;
  /** Multi-round deep research mode. */
  deepResearchEnabled: boolean;
  setDeepResearchEnabled: (on: boolean) => void;
  /** Multi-pass adversarial self-critique & refinement. */
  verifyEnabled: boolean;
  setVerifyEnabled: (on: boolean) => void;
  /** Automatically inject the universal Memory Vault into replies. */
  useMemory: boolean;
  setUseMemory: (on: boolean) => void;
  /** Active artifact open in the side-by-side Live Canvas (transient). */
  canvas: { lang: string; code: string; id: number } | null;
  setCanvas: (canvas: { lang: string; code: string } | null) => void;
  /** Optional reasoning depth hint for thinking models. */
  reasoningEffort: ReasoningEffort | undefined;
  setReasoningEffort: (effort: ReasoningEffort | undefined) => void;
  setDraft: (draft: string) => void;
  setActive: (id: string | null) => void;
  setModel: (ref: string) => void;
  setAllowPaid: (allow: boolean) => void;
  setSidebarWidth: (w: number) => void;
  startStream: (
    s: Omit<StreamingReply, "text" | "reasoning" | "model" | "modelName" | "fallback" | "retrying" | "error" | "userMessageId" | "tools">,
  ) => void;
  patchStream: (patch: Partial<StreamingReply>) => void;
  appendText: (text: string) => void;
  appendReasoning: (text: string) => void;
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
      toolsEnabled: false,
      setToolsEnabled: (toolsEnabled) => set({ toolsEnabled, ...(toolsEnabled ? { researchEnabled: false, deepResearchEnabled: false } : {}) }),
      researchEnabled: false,
      setResearchEnabled: (researchEnabled) =>
        set({ researchEnabled, ...(researchEnabled ? { toolsEnabled: false } : { deepResearchEnabled: false }) }),
      deepResearchEnabled: false,
      setDeepResearchEnabled: (deepResearchEnabled) =>
        set({ deepResearchEnabled, ...(deepResearchEnabled ? { researchEnabled: true, toolsEnabled: false } : {}) }),
      verifyEnabled: false,
      setVerifyEnabled: (verifyEnabled) => set({ verifyEnabled, ...(verifyEnabled ? { toolsEnabled: false } : {}) }),
      useMemory: true,
      setUseMemory: (useMemory) => set({ useMemory }),
      canvas: null,
      setCanvas: (canvas) => set((s) => ({ canvas: canvas && { ...canvas, id: (s.canvas?.id ?? 0) + 1 } })),
      reasoningEffort: undefined,
      setReasoningEffort: (reasoningEffort) => set({ reasoningEffort }),
      sidebarWidth: 300,
      streaming: null,
      setActive: (activeId) => set({ activeId }),
      setModel: (modelRef) => set({ modelRef }),
      setAllowPaid: (allowPaid) => set({ allowPaid }),
      setSidebarWidth: (sidebarWidth) => set({ sidebarWidth }),
      startStream: (s) =>
        set({ streaming: { ...s, userMessageId: null, text: "", reasoning: "", model: null, modelName: null, fallback: false, retrying: null, error: null, tools: [] } }),
      patchStream: (patch) => set((st) => (st.streaming ? { streaming: { ...st.streaming, ...patch } } : {})),
      appendText: (text) =>
        set((st) => (st.streaming ? { streaming: { ...st.streaming, text: st.streaming.text + text, retrying: null } } : {})),
      appendReasoning: (text) =>
        set((st) => (st.streaming ? { streaming: { ...st.streaming, reasoning: st.streaming.reasoning + text, retrying: null } } : {})),
      endStream: () => set({ streaming: null }),
    }),
    {
      name: "pexveth.chat",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ activeId, modelRef, allowPaid, sidebarWidth, toolsEnabled, researchEnabled, deepResearchEnabled, verifyEnabled, useMemory, reasoningEffort }) => ({
        activeId,
        modelRef,
        allowPaid,
        sidebarWidth,
        toolsEnabled,
        researchEnabled,
        deepResearchEnabled,
        verifyEnabled,
        useMemory,
        reasoningEffort,
      }),
    },
  ),
);
