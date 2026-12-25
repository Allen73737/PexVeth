import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { useNotifications } from "../../stores/notifications";
import { sessionActions } from "../../stores/session";
import { StorageSettings, formatBytes } from "./StorageSettings";

afterEach(() => {
  vi.restoreAllMocks();
  useNotifications.setState({ items: [] });
});
const said = () => useNotifications.getState().items.map((n) => n.description);

const usage = (over: Record<string, [number, number]>) =>
  ["chats", "images", "agents", "projects", "meaning", "memories", "apiLog", "activity", "other"].map((category) => {
    const [items, bytes] = over[category] ?? [0, 0];
    return { category, items, bytes };
  });

const show = (available: boolean) => {
  const calls: { url: string; method?: string; body?: unknown }[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, ...init });
    if (url === "/v1/storage/compact") return { beforeBytes: 30 * 1024 * 1024, afterBytes: 22 * 1024 * 1024 };
    if (url === "/v1/storage/audit/clear") return { removed: 12 };
    return {
      available,
      usage: usage({ chats: [40, 2 * 1024 * 1024], images: [3, 5 * 1024 * 1024], activity: [1, 900] }),
      diskBytes: available ? 60 * 1024 * 1024 : null,
      logBytes: available ? 33 * 1024 * 1024 : null,
      oldestActivity: "2026-01-02T00:00:00.000Z",
    };
  }) as typeof sessionActions.request);
  render(<QueryClientProvider client={new QueryClient()}><StorageSettings /></QueryClientProvider>);
  return calls;
};

it("formats sizes", () => {
  expect(formatBytes(900)).toBe("900 B");
  expect(formatBytes(1536)).toBe("1.5 KB");
  expect(formatBytes(150 * 1024 * 1024)).toBe("150 MB");
});

it("lists the biggest first, compacts, and asks before clearing activity", async () => {
  const calls = show(true);
  const list = await screen.findByRole("list", { name: "What uses space" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows[0]!.textContent).toContain("Images in chats");
  expect(rows[0]!.textContent).toContain("5.0 MB");
  expect(rows[1]!.textContent).toContain("40 items");
  expect(screen.getByText(/1 entry$/)).toBeTruthy();
  expect(screen.getByText("60 MB")).toBeTruthy();
  expect(screen.getByText(/33 MB of that is the database's working log/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Compact now" }));
  await waitFor(() => expect(said()).toContain("Data went from 30 MB to 22 MB, 8.0 MB given back to Windows."));

  fireEvent.click(screen.getByRole("radio", { name: "1 year" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear older entries" }));
  expect(calls.some((c) => c.url === "/v1/storage/audit/clear")).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("older than 1 year");
  fireEvent.click(screen.getByRole("button", { name: "Yes, remove them" }));
  await waitFor(() => expect(calls.find((c) => c.url === "/v1/storage/audit/clear")?.body).toEqual({ olderThanDays: 365 }));
  await waitFor(() => expect(said()).toContain("12 entries removed."));
});

it("only reports when not in the desktop app", async () => {
  show(false);
  expect(await screen.findByText("Compacting and clearing activity work in the PexVeth desktop app.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compact now" })).toBeNull();
});
