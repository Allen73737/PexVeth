/**
 * Studio's real terminals. Each lives outside React, so its screen survives hiding the panel and
 * switching workspaces. The processes are run by src-tauri/src/pty.rs.
 */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { notify } from "../../stores/notifications";
import { errorMessage } from "./native";
import type { Screen } from "./xterm";

export interface TerminalTool {
  id: string;
  name: string;
}
export interface Session {
  id: number;
  title: string;
  /** An AI coding tool, or null for a plain shell. */
  tool: string | null;
  root: string;
  rootName: string;
  startedAt: number;
  /** Set once it has ended. */
  exitCode: number | null;
}

export const useTerminals = create<{
  sessions: Session[];
  /** The session shown in the terminal panel; null shows the command runner. */
  shown: number | null;
}>()(() => ({ sessions: [], shown: null }));

export const listTools = () => invoke<TerminalTool[]>("pty_tools");

const screens = new Map<number, Screen>();
/** Output that arrived before the new terminal's id did. */
const early = new Map<number, string>();

let listening: Promise<unknown> | null = null;
/** Once per page. Terminals left over from before a reload have no screen any more, so they end. */
function listenOnce() {
  listening ??= import("@tauri-apps/api/event").then(async ({ listen }) => {
    await invoke("pty_close_all");
    await listen<{ id: number; data: string }>("pty-output", ({ payload: { id, data } }) => {
      const screen = screens.get(id);
      if (screen) screen.write(data);
      else early.set(id, (early.get(id) ?? "") + data);
    });
    await listen<{ id: number; code: number }>("pty-exit", ({ payload: { id, code } }) => {
      screens.get(id)?.write(`\r\n\x1b[2m[Ended with code ${code}]\x1b[0m\r\n`);
      useTerminals.setState((s) => ({ sessions: s.sessions.map((t) => (t.id === id ? { ...t, exitCode: code } : t)) }));
    });
  });
  return listening;
}

export const screenOf = (id: number) => screens.get(id);

export async function openTerminal(root: { path: string; name: string }, tool: TerminalTool | null): Promise<void> {
  try {
    const { createScreen } = await import("./xterm");
    await listenOnce();
    let id = 0;
    const screen = createScreen({
      onData: (data) => void invoke("pty_write", { id, data }).catch(() => {}),
      onResize: (cols, rows) => void invoke("pty_resize", { id, cols, rows }),
    });
    try {
      id = await invoke<number>("pty_open", { root: root.path, tool: tool?.id ?? null, cols: screen.cols, rows: screen.rows });
    } catch (err) {
      screen.dispose();
      throw err;
    }
    screens.set(id, screen);
    screen.write(early.get(id) ?? "");
    early.delete(id);
    useTerminals.setState((s) => ({
      sessions: [...s.sessions, { id, title: tool?.name ?? "PowerShell", tool: tool?.id ?? null, root: root.path, rootName: root.name, startedAt: Date.now(), exitCode: null }],
      shown: id,
    }));
  } catch (err) {
    notify({ tone: "error", title: `${tool?.name ?? "The terminal"} did not start`, description: errorMessage(err) });
  }
}

/** Ends the session and closes its tab. */
export async function closeTerminal(id: number): Promise<void> {
  await invoke("pty_close", { id }).catch(() => {});
  screens.get(id)?.dispose();
  screens.delete(id);
  useTerminals.setState((s) => ({ sessions: s.sessions.filter((t) => t.id !== id), shown: s.shown === id ? null : s.shown }));
}
