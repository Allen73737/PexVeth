import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { KnowledgeHit } from "@pexveth/api-contracts";
import { useLayout } from "../../stores/layout";
import { sessionActions, useSession } from "../../stores/session";
import { useChat } from "../chat/store";
import KnowledgeWorkspace, { Highlight } from "./index";

beforeEach(() => useSession.setState({ status: "signed_in" } as never));
afterEach(() => vi.restoreAllMocks());

const hits: KnowledgeHit[] = [
  { id: "chat:1", source: "chats", title: "Billing plan", snippet: "Use «PostgreSQL», it handles transactions", ref: { conversationId: "cnv_1" }, at: "2026-12-01T00:00:00Z", match: "keyword" },
  { id: "file:2", source: "folders", title: "Notes/decisions.md", snippet: "We chose «PostgreSQL» <img src=x onerror=alert(1)>", ref: { folderId: "kfd_1", path: "decisions.md", line: 5 }, at: null, match: "both" },
];

function mock(folders: object[] = []) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body });
    if (url === "/v1/knowledge/search") return { hits, problems: [] };
    if (url === "/v1/knowledge/answer") return { answer: "You chose PostgreSQL for billing [1][2].", hits, model: "groq:llama", problems: [] };
    if (url === "/v1/knowledge/folders") return { folders, available: true };
    if (url === "/v1/models/embeddings") return { models: [{ ref: "openrouter:embed", displayName: "Embed", locality: "cloud", freeTier: true, providerName: "OpenRouter" }, { ref: "ollama:nomic", displayName: "Nomic", locality: "local", freeTier: true, providerName: "Ollama" }] };
    return {};
  }) as typeof sessionActions.request);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <KnowledgeWorkspace />
    </QueryClientProvider>,
  );
  return calls;
}

it("highlights matches as text, never as HTML", () => {
  const { container } = render(<p><Highlight text="a «b» <img src=x>" /></p>);
  expect(container.querySelector("mark")?.textContent).toBe("b");
  expect(container.querySelector("img")).toBeNull();
});

it("searches chosen places, opens a chat, and answers with links to its sources", async () => {
  const calls = mock();
  fireEvent.change(screen.getByLabelText("Search everything"), { target: { value: "billing database" } });
  fireEvent.click(screen.getByRole("button", { name: /Memories/ }));
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const results = await screen.findByRole("list", { name: "Results" });
  expect(calls.find((c) => c.url === "/v1/knowledge/search")?.body).toEqual({ query: "billing database", sources: ["chats", "projects", "notes", "meetings", "folders"] });
  expect(within(results).getByText("decisions.md:5")).toBeTruthy();
  expect(within(results).getByText("words and meaning")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  const answer = await screen.findByRole("region", { name: "Answer" });
  expect(within(answer).getByRole("link", { name: "[2]" }).getAttribute("href")).toBe("#hit-2");
  expect(calls.find((c) => c.url === "/v1/knowledge/answer")?.body).toMatchObject({ query: "billing database", model: expect.any(String) });

  fireEvent.click(within(screen.getByRole("list", { name: "Results" })).getByRole("button", { name: "Billing plan" }));
  expect(useChat.getState().activeId).toBe("cnv_1");
  expect(useLayout.getState().activeWorkspace).toBe("chat");
});

it("asks before sending a folder to an online model, and not for one on this PC", async () => {
  const calls = mock([{ id: "kfd_1", path: "C:\\Notes", name: "Notes", status: "ready", error: null, fileCount: 3, chunkCount: 9, embeddingModel: null, cloudConsent: false, indexedAt: null }]);
  const select = (await screen.findByLabelText("Search Notes by meaning")) as HTMLSelectElement;
  await waitFor(() => expect(select.options.length).toBe(3));
  fireEvent.change(select, { target: { value: "openrouter:embed" } });
  const consent = screen.getByRole("alert");
  expect(consent.textContent).toContain("text of every file");
  expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  fireEvent.click(within(consent).getByRole("button", { name: "Send and continue" }));
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/knowledge/folders/kfd_1", method: "PATCH", body: { embeddingModel: "openrouter:embed", cloudConsent: true } }));

  fireEvent.change(select, { target: { value: "ollama:nomic" } });
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/knowledge/folders/kfd_1", method: "PATCH", body: { embeddingModel: "ollama:nomic", cloudConsent: false } }));
});
