/**
 * Studio's bridge to the Rust runtime (src-tauri/src/workspace.rs and runner.rs). Every path is
 * relative to a workspace root the user picked in the native folder dialog; Rust enforces that.
 */
import { invoke } from "@tauri-apps/api/core";

export interface WorkspaceRoot {
  path: string;
  name: string;
  /** Commands (terminal, Git) are allowed here. Granted only through a native confirmation. */
  trusted: boolean;
}

export interface DirEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  size: number;
}

export interface FileContent {
  content: string;
  binary: boolean;
  size: number;
  modifiedMs: number;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface GitStatus {
  repository: boolean;
  branch: string | null;
  changes: { path: string; code: string }[];
}

export const pickWorkspace = () => invoke<WorkspaceRoot | null>("workspace_pick");
export const recentWorkspaces = () => invoke<WorkspaceRoot[]>("workspace_recent");
export const forgetWorkspace = (root: string) => invoke<void>("workspace_forget", { root });
export const trustWorkspace = (root: string) => invoke<boolean>("workspace_trust", { root });
export const untrustWorkspace = (root: string) => invoke<void>("workspace_untrust", { root });

export const listDir = (root: string, dir: string) => invoke<DirEntry[]>("fs_list", { root, dir });
export const readFile = (root: string, path: string) => invoke<FileContent>("fs_read", { root, path });
export const writeFile = (root: string, path: string, content: string, expectedModifiedMs: number | null) =>
  invoke<number>("fs_write", { root, path, content, expectedModifiedMs });
export const createEntry = (root: string, path: string, dir: boolean) => invoke<void>("fs_create", { root, path, dir });
export const renameEntry = (root: string, from: string, to: string) => invoke<void>("fs_rename", { root, from, to });
export const trashEntry = (root: string, path: string) => invoke<void>("fs_trash", { root, path });
export const indexFiles = (root: string) => invoke<string[]>("fs_index", { root });
export const searchFiles = (root: string, query: string) => invoke<SearchMatch[]>("fs_search", { root, query });

export const spawnProcess = (root: string, command: string, dir = "", interactive = false) =>
  invoke<number>("process_spawn", { root, command, dir, interactive });
export const writeProcess = (id: number, line: string) => invoke<void>("process_write", { id, line });
export const closeProcessInput = (id: number) => invoke<boolean>("process_close_input", { id });
export const killProcess = (id: number) => invoke<boolean>("process_kill", { id });

export const gitStatus = (root: string) => invoke<GitStatus>("git_status", { root });
export const gitDiff = (root: string, path: string) => invoke<string>("git_diff", { root, path });
export const gitCommit = (root: string, message: string, stageAll: boolean) => invoke<string>("git_commit", { root, message, stageAll });
export const gitStage = (root: string, paths: string[]) => invoke<void>("git_stage", { root, paths });
export const gitUnstage = (root: string, paths: string[]) => invoke<void>("git_unstage", { root, paths });
export interface GitBranchInfo {
  name: string;
  current: boolean;
}
export const gitBranches = (root: string) => invoke<GitBranchInfo[]>("git_branches", { root });
export const gitSwitch = (root: string, name: string, create: boolean) => invoke<void>("git_switch", { root, name, create });

export interface GitCommitInfo {
  hash: string;
  author: string;
  date: string;
  subject: string;
  refs: string;
}
/** How many commits one call returns at most. Mirrors LOG_PAGE in runner.rs. */
export const GIT_LOG_PAGE = 50;
export const gitLog = (root: string, skip: number, path: string | null) => invoke<GitCommitInfo[]>("git_log", { root, skip, path });
export const gitShow = (root: string, hash: string) => invoke<string>("git_show", { root, hash });

export interface GitRemote {
  /** Null when the repository has no remote. */
  name: string | null;
  url: string | null;
  /** The branch this one follows; null until it is first pushed. */
  upstream: string | null;
  ahead: number;
  behind: number;
}
export const gitRemote = (root: string) => invoke<GitRemote>("git_remote", { root });
export const gitFetch = (root: string) => invoke<void>("git_fetch", { root });
/** `merge`: allow a merge commit when both sides have new commits. A conflicting merge is undone. */
export const gitPull = (root: string, merge: boolean) => invoke<void>("git_pull", { root, merge });
export const gitPush = (root: string) => invoke<void>("git_push", { root });

/** One coding agent's own copy of the project (git_sync.rs). */
export interface Worktree {
  path: string;
  name: string;
  branch: string;
  files: number;
}
export const addWorktree = (root: string, name: string) => invoke<WorkspaceRoot>("worktree_add", { root, name });
export const listWorktrees = (root: string) => invoke<Worktree[]>("worktree_list", { root });
export const diffWorktree = (root: string, path: string) => invoke<string>("worktree_diff", { root, path });
export const mergeWorktree = (root: string, path: string, message: string) => invoke<void>("worktree_merge", { root, path, message });
export const removeWorktree = (root: string, path: string) => invoke<void>("worktree_remove", { root, path });

/** Language servers (lsp.rs). Messages are JSON-RPC, one per call. */
export const lspInstalled = (root: string) => invoke<string[]>("lsp_installed", { root });
export const lspStart = (root: string, server: string) => invoke<number>("lsp_start", { root, server });
export const lspSend = (id: number, message: string) => invoke<void>("lsp_send", { id, message });
export const lspStop = (id: number) => invoke<void>("lsp_stop", { id });
export const lspStopAll = () => invoke<void>("lsp_stop_all");
export async function onLsp(onMessage: (e: { id: number; message: string }) => void, onExit: (e: { id: number }) => void) {
  const { listen } = await import("@tauri-apps/api/event");
  await Promise.all([
    listen<{ id: number; message: string }>("lsp-message", (e) => onMessage(e.payload)),
    listen<{ id: number }>("lsp-exit", (e) => onExit(e.payload)),
  ]);
}

export interface StudioCheckpoint {
  id: string;
  at: number;
  workspace: string;
  kind: "apply" | "run";
  target: string;
  status: "applied" | "undone" | "ran" | "failed";
  before?: string | null;
  after?: string;
  detail?: string;
}

export const listCheckpoints = () => invoke<StudioCheckpoint[]>("studio_checkpoints_list");
export const saveCheckpoint = (checkpoint: StudioCheckpoint) => invoke<void>("studio_checkpoint_save", { checkpoint });
export const setCheckpointStatus = (id: string, status: StudioCheckpoint["status"]) => invoke<void>("studio_checkpoint_status", { id, status });

export interface ProcessOutput {
  id: number;
  stream: "stdout" | "stderr";
  data: string;
}

export interface ProcessExit {
  id: number;
  code: number | null;
}

export async function onProcessEvents(onOutput: (e: ProcessOutput) => void, onExit: (e: ProcessExit) => void) {
  const { listen } = await import("@tauri-apps/api/event");
  const offs = await Promise.all([
    listen<ProcessOutput>("process-output", (e) => onOutput(e.payload)),
    listen<ProcessExit>("process-exit", (e) => onExit(e.payload)),
  ]);
  return () => offs.forEach((off) => off());
}

/** Native errors arrive as `{ code, message }`; anything else is stringified. */
export function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

export function errorCode(err: unknown): string | null {
  return err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : null;
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}
