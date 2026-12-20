import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

let stored = { enabled: false, startWithWindows: false };
const invoke = vi.fn(async (cmd: string, args?: { wanted: typeof stored }) => {
  if (cmd === "background_set") stored = { ...args!.wanted, startWithWindows: args!.wanted.enabled && args!.wanted.startWithWindows };
  return stored;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
Object.assign(window, { __TAURI_INTERNALS__: {} });
const { BackgroundSettings } = await import("./BackgroundSettings");

it("is off at first; starting with Windows needs it on, and goes off with it", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BackgroundSettings />
    </QueryClientProvider>,
  );
  const [keep, start] = (await screen.findAllByRole("checkbox")) as [HTMLInputElement, HTMLInputElement];
  expect([keep.checked, start.checked, start.disabled]).toEqual([false, false, true]);
  fireEvent.click(keep);
  await waitFor(() => expect(start.disabled).toBe(false));
  fireEvent.click(start);
  await waitFor(() => expect(start.checked).toBe(true));
  fireEvent.click(keep);
  await waitFor(() => expect([keep.checked, start.checked]).toEqual([false, false]));
  expect(stored).toEqual({ enabled: false, startWithWindows: false });
});
