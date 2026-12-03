import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { notify } from "../../stores/notifications";
import {
  errorCode,
  errorMessage,
  readFile,
  spawnProcess,
  writeFile,
  type WorkspaceRoot,
} from "./native";

export interface EditorTab {
  path: string;
  /** Current editor text. */
  content: string;
  /** Text as last loaded from or saved to disk; `content !== saved` means unsaved changes. */
  saved: string;
  /** Disk modified time when loaded or saved, for conflict detection. */
  modifiedMs: number | null;
  binary: boolean;
  status: "loading" | "ready" | "error";
  error?: string;
  /** A save was refused because the file changed on disk. */
  conflict?: boolean;
}

export interface TerminalRun {
  id: number;
  command: string;
  origin: "user" | "assistant";
  output: string;
  exitCode: number | null;
  running: boolean;
  startedAt: number;
}

export type SidebarView = "files" | "search" | "git";

const MAX_OUTPUT_CHARS = 200_000;

interface StudioState {
  root: WorkspaceRoot | null;
  tabs: EditorTab[];
  activePath: string | null;
  sidebar: SidebarView;
  sidebarSize: number;
  assistantOpen: boolean;
  assistantSize: number;
  terminalOpen: boolean;
  runs: TerminalRun[];
  /** Bumped when files change on disk through Studio, so trees and Git refresh. */
  revision: number;
  /** Requested cursor position after opening a file from search. */
  reveal: { path: string; line: number } | null;

  openRoot: (root: WorkspaceRoot) => void;
  closeRoot: () => void;
  setRootTrusted: (trusted: boolean) => void;
  openFile: (path: string, line?: number) => Promise<void>;
  closeTab: (path: string) => void;
  setActive: (path: string) => void;
  setContent: (path: string, content: string) => void;
  save: (path: string, options?: { overwrite?: boolean }) => Promise<boolean>;
  reload: (path: string) => Promise<void>;
  /** Paths renamed or deleted outside the editor. */
  renamePaths: (from: string, to: string) => void;
  dropPaths: (prefix: string) => void;
  touch: () => void;
  setSidebar: (view: SidebarView) => void;
  setSidebarSize: (size: number) => void;
  setAssistantOpen: (open: boolean) => void;
  setAssistantSize: (size: number) => void;
  setTerminalOpen: (open: boolean) => void;
  run: (command: string, origin: TerminalRun["origin"]) => Promise<number | null>;
  appendOutput: (id: number, data: string) => void;
  finishRun: (id: number, code: number | null) => void;
  clearRuns: () => void;
}

const within = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export const useStudio = create<StudioState>()(
  persist(
    (set, get) => {
      const patchTab = (path: string, patch: Partial<EditorTab>) =>
        set((s) => ({ tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...patch } : t)) }));

      return {
        root: null,
        tabs: [],
        activePath: null,
        sidebar: "files",
        sidebarSize: 260,
        assistantOpen: true,
        assistantSize: 380,
        terminalOpen: false,
        runs: [],
        revision: 0,
        reveal: null,

        openRoot: (root) => set({ root, tabs: [], activePath: null, runs: [], revision: get().revision + 1 }),
        closeRoot: () => set({ root: null, tabs: [], activePath: null, runs: [] }),
        setRootTrusted: (trusted) => set((s) => (s.root ? { root: { ...s.root, trusted } } : {})),

        openFile: async (path, line) => {
          const root = get().root;
          if (!root) return;
          set({ activePath: path, reveal: line ? { path, line } : null });
          if (get().tabs.some((t) => t.path === path)) return;
          set((s) => ({
            tabs: [...s.tabs, { path, content: "", saved: "", modifiedMs: null, binary: false, status: "loading" }],
          }));
          try {
            const file = await readFile(root.path, path);
            patchTab(path, { content: file.content, saved: file.content, modifiedMs: file.modifiedMs, binary: file.binary, status: "ready" });
          } catch (err) {
            patchTab(path, { status: "error", error: errorMessage(err) });
          }
        },

        closeTab: (path) =>
          set((s) => {
            const index = s.tabs.findIndex((t) => t.path === path);
            const tabs = s.tabs.filter((t) => t.path !== path);
            const activePath = s.activePath === path ? (tabs[Math.min(index, tabs.length - 1)]?.path ?? null) : s.activePath;
            return { tabs, activePath };
          }),

        setActive: (activePath) => set({ activePath }),
        setContent: (path, content) => patchTab(path, { content }),

        save: async (path, options) => {
          const root = get().root;
          const tab = get().tabs.find((t) => t.path === path);
          if (!root || !tab || tab.status !== "ready" || tab.binary) return false;
          const content = tab.content;
          try {
            const modifiedMs = await writeFile(root.path, path, content, options?.overwrite ? null : tab.modifiedMs);
            patchTab(path, { saved: content, modifiedMs, conflict: false });
            set((s) => ({ revision: s.revision + 1 }));
            return true;
          } catch (err) {
            if (errorCode(err) === "conflict") {
              patchTab(path, { conflict: true });
            } else {
              notify({ tone: "error", title: `Could not save ${path}`, description: errorMessage(err) });
            }
            return false;
          }
        },

        reload: async (path) => {
          const root = get().root;
          if (!root) return;
          try {
            const file = await readFile(root.path, path);
            patchTab(path, { content: file.content, saved: file.content, modifiedMs: file.modifiedMs, binary: file.binary, status: "ready", conflict: false });
          } catch (err) {
            notify({ tone: "error", title: `Could not reload ${path}`, description: errorMessage(err) });
          }
        },

        renamePaths: (from, to) =>
          set((s) => {
            const map = (p: string) => (within(p, from) ? to + p.slice(from.length) : p);
            return {
              tabs: s.tabs.map((t) => ({ ...t, path: map(t.path) })),
              activePath: s.activePath ? map(s.activePath) : null,
              revision: s.revision + 1,
            };
          }),

        dropPaths: (prefix) =>
          set((s) => {
            const tabs = s.tabs.filter((t) => !within(t.path, prefix));
            const activePath = s.activePath && within(s.activePath, prefix) ? (tabs.at(-1)?.path ?? null) : s.activePath;
            return { tabs, activePath, revision: s.revision + 1 };
          }),

        touch: () => set((s) => ({ revision: s.revision + 1 })),
        setSidebar: (sidebar) => set({ sidebar }),
        setSidebarSize: (sidebarSize) => set({ sidebarSize }),
        setAssistantOpen: (assistantOpen) => set({ assistantOpen }),
        setAssistantSize: (assistantSize) => set({ assistantSize }),
        setTerminalOpen: (terminalOpen) => set({ terminalOpen }),

        run: async (command, origin) => {
          const root = get().root;
          if (!root) return null;
          set({ terminalOpen: true });
          try {
            const id = await spawnProcess(root.path, command);
            set((s) => ({
              runs: [...s.runs.slice(-19), { id, command, origin, output: "", exitCode: null, running: true, startedAt: Date.now() }],
            }));
            return id;
          } catch (err) {
            notify({ tone: "error", title: "Command did not start", description: errorMessage(err) });
            return null;
          }
        },

        appendOutput: (id, data) =>
          set((s) => ({
            runs: s.runs.map((r) => (r.id === id ? { ...r, output: (r.output + data).slice(-MAX_OUTPUT_CHARS) } : r)),
          })),

        finishRun: (id, exitCode) =>
          set((s) => ({
            runs: s.runs.map((r) => (r.id === id ? { ...r, exitCode, running: false } : r)),
            revision: s.revision + 1,
          })),

        clearRuns: () => set((s) => ({ runs: s.runs.filter((r) => r.running) })),
      };
    },
    {
      name: "pexveth.studio",
      version: 1,
      storage: createJSONStorage(() => localStorage),
      // Layout only. The workspace itself is reopened from the runtime's recent list.
      partialize: ({ sidebarSize, assistantSize, assistantOpen, terminalOpen, sidebar }) => ({
        sidebarSize,
        assistantSize,
        assistantOpen,
        terminalOpen,
        sidebar,
      }),
    },
  ),
);

export const isDirty = (t: EditorTab) => t.status === "ready" && t.content !== t.saved;
