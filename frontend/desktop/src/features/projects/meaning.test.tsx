import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Project } from "@pexveth/api-contracts";
import { sessionActions } from "../../stores/session";
import { Meaning } from "./Meaning";

afterEach(() => vi.restoreAllMocks());
const project: Project = { id: "prj_1", name: "Garage", description: "", instructions: "", embeddingModel: null, conversationCount: 0, createdAt: "", updatedAt: "" };

it("lists embedding models with where they run, warns before sending files to the cloud, and saves the choice", async () => {
  const patches: unknown[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { body?: unknown }) => {
    if (url === "/v1/models/embeddings")
      return { models: [{ ref: "ollama:nomic-embed-text", displayName: "nomic-embed-text", locality: "local", freeTier: true, providerName: "Ollama" }, { ref: "openrouter:e", displayName: "E", locality: "cloud", freeTier: false, providerName: "OpenRouter" }] };
    patches.push(init?.body);
    return { project: { ...project, ...(init?.body as object) } };
  }) as typeof sessionActions.request);
  const { rerender } = render(<QueryClientProvider client={new QueryClient()}><Meaning project={project} /></QueryClientProvider>);
  const select = (await screen.findByLabelText("Search files by meaning")) as HTMLSelectElement;
  await waitFor(() => expect(select.options).toHaveLength(3));
  expect([...select.options].map((o) => o.textContent)).toEqual(["Off: match words only", "nomic-embed-text · Ollama (on this PC)", "E · OpenRouter (paid)"]);
  fireEvent.change(select, { target: { value: "openrouter:e" } });
  await waitFor(() => expect(patches).toEqual([{ embeddingModel: "openrouter:e" }]));
  rerender(<QueryClientProvider client={new QueryClient()}><Meaning project={{ ...project, embeddingModel: "openrouter:e" }} /></QueryClientProvider>);
  expect(await screen.findByText(/sent to OpenRouter to be indexed/)).toBeTruthy();
});
