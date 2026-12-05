import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationSummary, Skill } from "@pexveth/api-contracts";
import { chatKeys } from "../features/chat/api";
import { useChat } from "../features/chat/store";
import { skillKeys } from "../features/extensions/api";
import { useLayout } from "../stores/layout";
import { useSession } from "../stores/session";
import { CommandPalette, rankCommands, type PaletteCommand } from "./CommandPalette";

const convo = (id: string, title: string, updatedAt: string, pinned = false): ConversationSummary => ({
  id,
  title,
  modelRef: null,
  pinned,
  projectId: null,
  createdAt: updatedAt,
  updatedAt,
});
const skill: Skill = {
  id: "skl_1",
  name: "Commit message",
  description: "From a diff",
  template: "Write a commit message for {{diff}}",
  variables: ["diff"],
  useCount: 0,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};

function renderPalette() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.list, [
    ...Array.from({ length: 6 }, (_, i) => convo(`c${i}`, `Old chat ${i}`, `2026-11-0${i + 1}T00:00:00Z`)),
    convo("cpin", "Pinned plan", "2026-10-01T00:00:00Z", true),
  ]);
  client.setQueryData(skillKeys.list, [skill]);
  render(
    <QueryClientProvider client={client}>
      <CommandPalette />
    </QueryClientProvider>,
  );
  act(() => useLayout.getState().setPaletteOpen(true));
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  useSession.setState({ status: "signed_in" });
  useLayout.setState({ activeWorkspace: "settings", paletteOpen: false });
  useChat.setState({ activeId: null, toolsEnabled: false, draft: "" });
});

const titles = () => screen.getAllByRole("option").map((o) => o.querySelector(".palette__title")?.textContent);

describe("command palette actions", () => {
  it("lists pinned and recent chats first when empty, and finds any chat by typing", async () => {
    renderPalette();
    const empty = titles();
    expect(empty).toContain("Open chat: Pinned plan");
    expect(empty).toContain("Open chat: Old chat 5");
    expect(empty).not.toContain("Open chat: Old chat 0");
    expect(empty.indexOf("Open chat: Pinned plan")).toBeLessThan(empty.indexOf("Open chat: Old chat 5"));

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "old chat 0" } });
    expect(titles()[0]).toBe("Open chat: Old chat 0");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(useChat.getState().activeId).toBe("c0");
    expect(useLayout.getState().activeWorkspace).toBe("chat");
  });

  it("starts a new chat and toggles agent tools", async () => {
    useChat.setState({ activeId: "c3" });
    renderPalette();
    fireEvent.click(screen.getByText("New chat"));
    expect(useChat.getState().activeId).toBeNull();
    expect(useLayout.getState().activeWorkspace).toBe("chat");

    act(() => useLayout.getState().setPaletteOpen(true));
    fireEvent.click(await screen.findByText("Turn agent tools on"));
    expect(useChat.getState().toolsEnabled).toBe(true);
    act(() => useLayout.getState().setPaletteOpen(true));
    expect(await screen.findByText("Turn agent tools off")).toBeTruthy();
  });

  it("opens a skill's fill-in form and inserts the result into Chat", async () => {
    renderPalette();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "commit" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    const field = await screen.findByLabelText("diff");
    fireEvent.change(field, { target: { value: "+ added a line" } });
    fireEvent.click(screen.getByRole("button", { name: "Insert into Chat" }));
    expect(useChat.getState().draft).toBe("Write a commit message for + added a line");
    expect(useLayout.getState().activeWorkspace).toBe("chat");
  });

  it("opens settings pages by name", async () => {
    renderPalette();
    expect(titles()).not.toContain("Settings: Diagnostics");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "diagnos" } });
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(useLayout.getState().settingsSection).toBe("diagnostics");
  });

  it("keeps quiet commands out of the empty list and matches keywords", () => {
    const cmds: PaletteCommand[] = [
      { id: "a", title: "Alpha", run: () => {} },
      { id: "b", title: "Beta", quiet: true, keywords: "gamma", run: () => {} },
    ];
    expect(rankCommands(cmds, "").map((c) => c.id)).toEqual(["a"]);
    expect(rankCommands(cmds, "gamma").map((c) => c.id)).toEqual(["b"]);
  });
});
