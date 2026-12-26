import { create } from "zustand";
import { isNative } from "../../services/native";
import { notify } from "../../stores/notifications";
import { saveChat, type SavedChat } from "./chats";
import { applyHunks, withLineEndings } from "./edits";
import { errorCode, errorMessage, listCheckpoints, readFile, saveCheckpoint, setCheckpointStatus, writeFile } from "./native";
import type { Level } from "./permissions";
import type { AssistantMode, Proposal } from "./proposals";
import { useStudio } from "./store";

export interface AssistantMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Resolved model for assistant replies. */
  model?: string;
  error?: string;
  streaming?: boolean;
  /** True for automatic workspace tool-feedback turns in Autopilot mode. */
  internal?: boolean;
}

/** One reviewed action, for the Agents activity log. Checkpoints let an applied change be undone. */
export interface ActivityEntry {
  id: string;
  at: number;
  workspace: string;
  kind: "apply" | "run";
  /** File path or command. */
  target: string;
  status: "applied" | "undone" | "ran" | "failed";
  /** Contents before the change (`null` when the file did not exist). Memory only. */
  before?: string | null;
  after?: string;
  detail?: string;
}

/** `${messageId}:${index}` → what the user decided about that proposal. */
export type ProposalDecision = { state: "applied"; activityId: string } | { state: "discarded" } | { state: "ran"; activityId: string; runId: number | null };

export type ChangeItem = { key: string; path: string; content: string | ((before: string) => string) };
/** How a proposed change turns the file as it is now into the new one. */
export const contentOf = (p: Extract<Proposal, { kind: "file" | "edit" }>): ChangeItem["content"] => (p.kind === "file" ? p.content : (before) => applyHunks(before, p.hunks));

interface AssistantState {
  /** Which saved chat the messages belong to. */
  chatId: string;
  mode: AssistantMode;
  autopilot: boolean;
  /** What it may do without asking. Never kept: opening a folder starts at asking again. */
  level: Level;
  /** Exact commands the user said it may run from now on, in this folder. */
  allowed: string[];
  messages: AssistantMessage[];
  decisions: Record<string, ProposalDecision>;
  activity: ActivityEntry[];
  hydrated: boolean;
  setMode: (mode: AssistantMode) => void;
  setAutopilot: (on: boolean) => void;
  hydrateActivity: () => Promise<void>;
  push: (m: AssistantMessage) => void;
  patch: (id: string, patch: Partial<AssistantMessage>) => void;
  /** Starts an empty chat; the old one stays in the list of earlier chats. */
  clear: () => void;
  openChat: (chat: SavedChat) => void;
  decide: (key: string, decision: ProposalDecision) => void;
  /** Resolves true when the file was written. */
  applyFile: (key: string, path: string, content: string | ((before: string) => string)) => Promise<boolean>;
  /** The same without notices; resolves to what went wrong, or null. */
  tryApply: (key: string, path: string, content: ChangeItem["content"]) => Promise<string | null>;
  /** Applies several proposals in order and stops at the first one that fails. Returns how many were applied. */
  applyAll: (items: ChangeItem[]) => Promise<number>;
  /** Resolves true when the change was undone. */
  undo: (activityId: string) => Promise<boolean>;
  /** Undoes several changes, newest first, and stops at the first one that can't be undone. */
  undoAll: (activityIds: string[]) => Promise<number>;
  recordRun: (key: string | null, command: string, ok: boolean, detail?: string, runId?: number | null) => string;
}

let seq = 0;
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(seq++).toString(36)}`;

export const useAssistant = create<AssistantState>()((set, get) => ({
  chatId: newId("chat"),
  mode: "agent",
  autopilot: true,
  level: "ask",
  allowed: [],
  messages: [],
  decisions: {},
  activity: [],
  hydrated: false,
  setMode: (mode) => set({ mode }),
  setAutopilot: (autopilot) => set({ autopilot }),
  hydrateActivity: async () => {
    if (get().hydrated || !isNative()) return;
    set({ hydrated: true });
    try {
      const saved = await listCheckpoints();
      if (saved.length > 0) {
        set((s) => {
          const seen = new Set(s.activity.map((a) => a.id));
          return { activity: [...s.activity, ...saved.filter((c) => !seen.has(c.id))].slice(0, 200) };
        });
      }
    } catch {
      // Non-fatal in case local DB is unavailable.
    }
  },
  push: (m) => set((s) => ({ messages: [...s.messages, m] })),
  patch: (id, patch) => set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),
  clear: () => set({ chatId: newId("chat"), messages: [], decisions: {} }),
  openChat: (chat) => set({ chatId: chat.id, messages: chat.messages, decisions: chat.decisions }),
  decide: (key, decision) => set((s) => ({ decisions: { ...s.decisions, [key]: decision } })),

  applyFile: async (key, path, change) => {
    const failed = await get().tryApply(key, path, change);
    if (failed === null) notify({ tone: "success", title: `Applied changes to ${path}` });
    else notify({ tone: "error", title: `Could not apply changes to ${path}`, description: failed });
    return failed === null;
  },

  tryApply: async (key, path, change) => {
    const studio = useStudio.getState();
    const root = studio.root;
    if (!root) return "No folder is open.";
    try {
      // Read the current disk state so the checkpoint is exact and the write is conflict-checked.
      let before: string | null = null;
      let modifiedMs: number | null = null;
      try {
        const current = await readFile(root.path, path);
        if (current.binary) throw new Error("That file is binary; the assistant can only edit text files.");
        before = current.content;
        modifiedMs = current.modifiedMs;
      } catch (err) {
        // Only a missing file means "create"; anything else (too large, forbidden) must stop here,
        // or we would overwrite a file without a checkpoint.
        if (errorCode(err) !== "not_found") throw err;
      }
      if (typeof change === "function" && before === null) throw new Error("There is no such file to edit.");
      const content = typeof change === "function" ? change(before!) : withLineEndings(before, change);
      const openTab = studio.tabs.find((t) => t.path === path);
      if (openTab && openTab.content !== openTab.saved) {
        throw new Error(`${path} has unsaved changes in the editor. Save or revert them first.`);
      }
      const nextModified = await writeFile(root.path, path, content, modifiedMs);
      const activityId = newId("act");
      const entry: ActivityEntry = { id: activityId, at: Date.now(), workspace: root.name, kind: "apply", target: path, status: "applied", before, after: content };
      set((s) => ({
        activity: [entry, ...s.activity].slice(0, 200),
        decisions: { ...s.decisions, [key]: { state: "applied", activityId } },
      }));
      if (isNative()) void saveCheckpoint(entry).catch(() => {});
      if (openTab) {
        useStudio.setState((s) => ({
          tabs: s.tabs.map((t) => (t.path === path ? { ...t, content, saved: content, modifiedMs: nextModified, conflict: false } : t)),
        }));
      }
      studio.touch();
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  },

  applyAll: async (items) => {
    let done = 0;
    for (const item of items) {
      if (!(await get().applyFile(item.key, item.path, item.content))) break;
      done++;
    }
    return done;
  },

  undoAll: async (activityIds) => {
    let done = 0;
    for (const id of [...activityIds].reverse()) {
      if (!(await get().undo(id))) break;
      done++;
    }
    return done;
  },

  undo: async (activityId) => {
    const entry = get().activity.find((a) => a.id === activityId);
    const root = useStudio.getState().root;
    if (!entry || entry.kind !== "apply" || entry.status !== "applied" || !root) return false;
    if (entry.workspace !== root.name) {
      notify({ tone: "warning", title: `Open ${entry.workspace} in Studio to undo this change` });
      return false;
    }
    try {
      const current = await readFile(root.path, entry.target);
      if (current.content !== entry.after) {
        throw new Error("The file has changed since this edit was applied, so undoing could lose later work.");
      }
      if (entry.before === null || entry.before === undefined) {
        const { trashEntry } = await import("./native");
        await trashEntry(root.path, entry.target);
        useStudio.getState().dropPaths(entry.target);
      } else {
        const modifiedMs = await writeFile(root.path, entry.target, entry.before, current.modifiedMs);
        useStudio.setState((s) => ({
          tabs: s.tabs.map((t) => (t.path === entry.target ? { ...t, content: entry.before!, saved: entry.before!, modifiedMs } : t)),
        }));
        useStudio.getState().touch();
      }
      set((s) => ({ activity: s.activity.map((a) => (a.id === activityId ? { ...a, status: "undone" } : a)) }));
      if (isNative()) void setCheckpointStatus(activityId, "undone").catch(() => {});
      notify({ tone: "success", title: `Undid the change to ${entry.target}` });
      return true;
    } catch (err) {
      notify({ tone: "error", title: "Could not undo", description: errorMessage(err) });
      return false;
    }
  },

  recordRun: (key, command, ok, detail, runId = null) => {
    const activityId = newId("act");
    const workspace = useStudio.getState().root?.name ?? "";
    const entry: ActivityEntry = { id: activityId, at: Date.now(), workspace, kind: "run", target: command, status: ok ? "ran" : "failed", ...(detail !== undefined ? { detail } : {}) };
    set((s) => ({
      activity: [entry, ...s.activity].slice(0, 200),
      decisions: key && ok ? { ...s.decisions, [key]: { state: "ran", activityId, runId } } : s.decisions,
    }));
    if (isNative()) void saveCheckpoint(entry).catch(() => {});
    return activityId;
  },
}));

// ------------------------------------------------------------------ keeping chats

let unsaved: SavedChat | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Writes down what changed, without waiting for the pause. */
export async function keepChat(): Promise<void> {
  clearTimeout(timer);
  const chat = unsaved;
  unsaved = null;
  if (chat) await saveChat(chat).catch(() => {}); // Losing the list of earlier chats must not stop the work.
}

useAssistant.subscribe((s, old) => {
  const root = useStudio.getState().root?.path;
  if ((s.messages === old.messages && s.decisions === old.decisions) || s.chatId !== old.chatId || !root || !s.messages.length || s.messages.some((m) => m.streaming)) return;
  const title = s.messages.find((m) => m.role === "user" && !m.internal)?.content.replace(/\s+/g, " ").slice(0, 80) ?? "Chat";
  // Commands are numbered anew after a restart, so an old number would point at another command.
  const decisions = Object.fromEntries(Object.entries(s.decisions).map(([k, d]) => [k, d.state === "ran" ? { ...d, runId: null } : d]));
  unsaved = { id: s.chatId, root, title, at: Date.now(), messages: s.messages, decisions };
  clearTimeout(timer);
  timer = setTimeout(() => void keepChat(), 500);
});

// Each folder has its own chats, and starts at asking again.
useStudio.subscribe((s, old) => {
  if (s.root?.path === old.root?.path) return;
  void keepChat();
  useAssistant.setState({ level: "ask", allowed: [] });
  useAssistant.getState().clear();
});
