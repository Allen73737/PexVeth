import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type { Screen } from "./xterm";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
const heard = new Map<string, (e: { payload: unknown }) => void>();
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, f: (e: { payload: unknown }) => void) => (heard.set(name, f), () => {}) }));
let typed: (data: string) => void = () => {};
const written: string[] = [];
vi.mock("./xterm", () => ({
  createScreen: (on: { onData(d: string): void }): Screen => {
    typed = on.onData;
    return { cols: 80, rows: 24, write: (d) => d && written.push(d), attach: (p) => (p.append("SCREEN"), () => {}), dispose: () => written.push("disposed") };
  },
}));

const { TerminalPanel } = await import("./TerminalPanel");
const { StudioActivity } = await import("../agents/Activity");
const { useStudio } = await import("./store");

beforeEach(() => {
  let next = 0;
  native.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "pty_tools") return [{ id: "claude", name: "Claude Code" }];
    if (cmd === "pty_open") {
      // Output can arrive before the id does.
      heard.get("pty-output")!({ payload: { id: next + 1, data: "hello" } });
      return ++next;
    }
  });
  useStudio.getState().openRoot({ path: "C:\\work\\app", name: "app", trusted: true });
});
const withClient = (ui: React.ReactElement) => <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>;

it("opens a shell and an AI tool as tabs, carries typing and output, and ends them", async () => {
  const { unmount } = render(withClient(<TerminalPanel />));
  fireEvent.click(screen.getByRole("button", { name: "New terminal" }));
  expect(await screen.findByRole("tab", { name: "PowerShell", selected: true })).toBeTruthy();
  expect(written).toEqual(["hello"]);
  typed("dir\r");
  expect(native.invoke).toHaveBeenCalledWith("pty_write", { id: 1, data: "dir\r" });

  fireEvent.change(await screen.findByLabelText("Start an AI coding tool"), { target: { value: "claude" } });
  expect(await screen.findByRole("tab", { name: "Claude Code", selected: true })).toBeTruthy();
  expect(native.invoke).toHaveBeenCalledWith("pty_open", { root: "C:\\work\\app", tool: "claude", cols: 80, rows: 24 });
  expect(native.invoke.mock.calls.filter(([c]) => c === "pty_close_all")).toHaveLength(1);

  act(() => heard.get("pty-exit")!({ payload: { id: 1, code: 0 } }));
  expect(screen.getByRole("tab", { name: "PowerShell (ended)" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close PowerShell" }));
  await waitFor(() => expect(screen.queryByRole("tab", { name: /PowerShell/ })).toBeNull());
  unmount();

  // The tool keeps running with the panel closed, and Agents can stop it.
  render(withClient(<StudioActivity />));
  expect(screen.getByText("Claude Code")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stop Claude Code" }));
  await waitFor(() => expect(screen.queryByText("Claude Code")).toBeNull());
  expect(native.invoke).toHaveBeenCalledWith("pty_close", { id: 2 });
});
