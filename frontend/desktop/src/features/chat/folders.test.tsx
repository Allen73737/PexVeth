import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionActions, useSession } from "../../stores/session";
import ChatWorkspace from "./index";
import { useChat } from "./store";

const at = "2026-12-19T00:00:00Z";
const chat = (id: string, title: string, folder: string | null) => ({ id, title, folder, modelRef: null, pinned: false, projectId: null, agentId: null, createdAt: at, updatedAt: at });
let chats: ReturnType<typeof chat>[];

beforeEach(() => {
  chats = [chat("c1", "Budget", "Work"), chat("c2", "Holiday", null)];
  useSession.setState({ status: "signed_in" });
  useChat.setState({ activeId: null, streaming: null });
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    if (url === "/v1/conversations") return { conversations: chats };
    if (url === "/v1/models") return { models: [] };
    if (url === "/v1/conversations/folders") {
      const { from, to } = init!.body as { from: string; to: string | null };
      return void (chats = chats.map((c) => (c.folder === from ? { ...c, folder: to } : c)));
    }
    if (url === "/v1/conversations/c2" && init?.method === "PATCH") {
      chats = chats.map((c) => (c.id === "c2" ? { ...c, ...(init.body as object) } : c));
      return { conversation: chats[1] };
    }
    throw new Error(`unexpected ${url}`);
  }) as typeof sessionActions.request);
});
afterEach(() => vi.restoreAllMocks());

it("files a chat in a folder, opens and renames the folder, and removing it keeps the chats", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatWorkspace />
    </QueryClientProvider>,
  );
  const work = await screen.findByRole("button", { name: "Work" });
  expect(screen.queryByText("Budget")).toBeNull();
  fireEvent.click(work);
  expect(screen.getByText("Budget")).toBeTruthy();

  fireEvent.click(within(screen.getByText("Holiday").closest("li")!).getByRole("button", { name: "Move to folder" }));
  const box = screen.getByLabelText("Folder (empty for none)");
  fireEvent.change(box, { target: { value: "Work" } });
  fireEvent.submit(box);
  await waitFor(() => expect(within(screen.getByRole("region", { name: "Folder Work" })).getByText("Holiday")).toBeTruthy());

  fireEvent.click(screen.getByRole("button", { name: "Rename folder Work" }));
  const name = screen.getByLabelText("Folder name");
  fireEvent.change(name, { target: { value: "Never mind" } });
  fireEvent.keyDown(name, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Work" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Remove folder Work and keep its chats" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Folder Work" })).toBeNull());
  expect(screen.getByText("Budget")).toBeTruthy();
  expect(screen.getByText("Holiday")).toBeTruthy();
});
