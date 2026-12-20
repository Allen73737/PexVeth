import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { sessionActions } from "../../stores/session";
import { SyncSettings } from "./SyncSettings";

afterEach(() => vi.restoreAllMocks());

it("needs the same long passphrase twice, then shows what was synced", async () => {
  let settings: object | null = null;
  const sent: unknown[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === "PUT") {
      sent.push(init.body);
      settings = { folder: "D:\\OneDrive", lastRunAt: "2026-12-21T10:00:00Z", lastError: null, lastReport: { devices: 1, added: 3, updated: 0, deleted: 0, unreadable: [] } };
      return { report: { devices: 1, added: 3, updated: 0, deleted: 0, unreadable: [] } };
    }
    return { available: true, settings };
  }) as typeof sessionActions.request);
  render(<QueryClientProvider client={new QueryClient()}><SyncSettings /></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText("Shared folder"), { target: { value: "D:\\OneDrive" } });
  fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: "short" } });
  expect(screen.getByText("Use at least 10 characters.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: "a long passphrase" } });
  fireEvent.change(screen.getByLabelText("Passphrase again"), { target: { value: "a long passphrasf" } });
  expect((screen.getByRole("button", { name: "Turn on sync" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Passphrase again"), { target: { value: "a long passphrase" } });
  fireEvent.click(screen.getByRole("button", { name: "Turn on sync" }));
  await waitFor(() => expect(sent).toEqual([{ folder: "D:\\OneDrive", passphrase: "a long passphrase" }]));
  expect(await screen.findByText(/1 other PC: 3 added/)).toBeTruthy();
});
