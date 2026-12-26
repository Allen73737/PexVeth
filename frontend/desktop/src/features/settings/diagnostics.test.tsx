import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type * as Updates from "../../services/updates";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("@tauri-apps/api/event", () => ({ listen: async (_: string, f: (e: { payload: number }) => void) => (f({ payload: 42 }), () => {}) }));
vi.mock("../../services/native", async (orig) => ({ ...(await orig<object>()), isNative: () => true }));
vi.mock("../../hooks/useStatus", () => ({
  useAppInfo: () => ({ data: { version: "1.2.3", os: "windows", arch: "x86_64", tauriVersion: "2.0", localDbSchemaVersion: 4 } }),
  useBackendHealth: () => ({ data: { status: "ok", version: "1.2.3", uptimeSeconds: 5, database: { driver: "pglite", status: "ok", latencyMs: 1 } } }),
}));
vi.mock("../../services/updates", async (orig) => ({
  ...(await orig<typeof Updates>()),
  checkForUpdates: async () => ({ status: "update", current: "1.2.3", latest: { version: "1.3.0", name: "1.3.0", notes: "", url: "https://github.com/Allen73737/PexVeth/releases/tag/v1.3.0", publishedAt: null } }),
}));

const { DiagnosticsSettings } = await import("./DiagnosticsSettings");
const { UpdatesSettings } = await import("./UpdatesSettings");
const { catchErrors, logError } = await import("../../services/errors");
const { useNotifications } = await import("../../stores/notifications");
const APP = "2026-12-26T10:00:00Z info started\n2026-12-26T10:01:00Z error page: it broke\n";
const ENGINE = '{"level":30,"msg":"listening"}\n{"level":50,"msg":"provider failed"}\n';

beforeEach(() => {
  native.invoke.mockReset();
  useNotifications.setState({ items: [] });
});
const show = () => render(<QueryClientProvider client={new QueryClient()}><DiagnosticsSettings /></QueryClientProvider>);

it("shows the logs, filters to problems, and copies exactly the report it shows", async () => {
  native.invoke.mockImplementation(async (cmd: string) => (cmd === "logs_read" ? { app: APP, engine: ENGINE, crashed: true } : undefined));
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
  show();
  expect((await screen.findByLabelText("app log")).textContent).toContain("info started");
  expect(screen.getByText(/didn't close properly/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Only problems"));
  expect(screen.getByLabelText("app log").textContent).toBe("2026-12-26T10:01:00Z error page: it broke");
  fireEvent.change(screen.getByLabelText("Log"), { target: { value: "engine" } });
  expect(screen.getByLabelText("engine log").textContent).toBe('{"level":50,"msg":"provider failed"}');

  fireEvent.click(screen.getByRole("button", { name: "Write a report" }));
  fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "Chat froze" } });
  fireEvent.click(screen.getByRole("button", { name: "Copy report" }));
  await waitFor(() => expect(copied).toHaveLength(1));
  expect(copied[0]).toBe(screen.getByLabelText("Report").textContent);
  for (const part of ["Chat froze", "PexVeth 1.2.3 on windows", "it broke", "provider failed"]) expect(copied[0]).toContain(part);
});

it("logs each distinct error once, however often it repeats", () => {
  native.invoke.mockResolvedValue(undefined);
  catchErrors();
  const err = new Error("boom");
  for (let i = 0; i < 5; i++) window.dispatchEvent(new ErrorEvent("error", { error: err }));
  logError("workspace", "other");
  expect(native.invoke.mock.calls.map(([, a]) => (a as { message: string }).message.split("\n")[0])).toEqual(["page: Error: boom", "workspace: other"]);
});

it("installs a signed update itself, and otherwise links to the release", async () => {
  native.invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "update_check") return { supported: true, version: "1.3.0" };
    throw { code: "update_error", message: "the signature is wrong" };
  });
  const { unmount } = render(<UpdatesSettings />);
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  fireEvent.click(await screen.findByRole("button", { name: "Install 1.3.0 and restart" }));
  await waitFor(() => expect(useNotifications.getState().items.some((n) => n.description === "the signature is wrong")).toBe(true));
  expect(screen.getByRole("button", { name: "Install 1.3.0 and restart" })).toBeTruthy();
  unmount();

  native.invoke.mockResolvedValue({ supported: false, version: null });
  render(<UpdatesSettings />);
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  expect(await screen.findByRole("button", { name: "Download 1.3.0" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Install/ })).toBeNull();
});
