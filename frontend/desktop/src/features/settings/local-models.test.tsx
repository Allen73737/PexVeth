import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { useChat } from "../chat/store";
import { sessionActions } from "../../stores/session";
import { LocalModelsSettings } from "./LocalModelsSettings";

afterEach(() => vi.restoreAllMocks());
const GB = 1024 ** 3;
const hardware = { totalRamBytes: 16 * GB, freeRamBytes: 6 * GB, cpuThreads: 8, gpuName: "Test GPU", vramBytes: 8 * GB };
const suggested = [
  { name: "llama3.2:3b", label: "Llama 3.2 3B", about: "Small", downloadBytes: 2 * GB, kinds: ["chat"], installed: true, fit: "gpu" },
  { name: "qwen3:8b", label: "Qwen 3 8B", about: "Thinks", downloadBytes: 5 * GB, kinds: ["reasoning"], installed: false, fit: "gpu" },
  { name: "huge:70b", label: "Huge 70B", about: "Big", downloadBytes: 40 * GB, kinds: ["chat"], installed: false, fit: "too_big" },
];

const show = (running: boolean) => {
  const calls: { url: string; body?: unknown }[] = [];
  vi.spyOn(sessionActions, "request").mockImplementation((async (url: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === "POST") calls.push({ url, body: init.body });
    if (url === "/v1/local-models/benchmark") return { name: "llama3.2:3b", tokensPerSecond: 24.5, promptTokensPerSecond: 80, loadSeconds: 1.2, totalSeconds: 5, onGpu: true };
    if (init?.method === "POST") return { ok: true };
    return {
      available: true,
      running,
      version: running ? "0.9.0" : null,
      hardware,
      installed: running ? [{ name: "llama3.2:3b", sizeBytes: 2 * GB, modifiedAt: "2026-12-01T00:00:00Z", family: "llama", parameters: "3.2B", quantization: "Q4_K_M", loaded: false, onGpu: false, fit: "gpu" }] : [],
      suggested,
      pulls: running ? [{ name: "gemma3:4b", status: "downloading", completedBytes: GB, totalBytes: 4 * GB, error: null }] : [],
    };
  }) as typeof sessionActions.request);
  render(<QueryClientProvider client={new QueryClient()}><LocalModelsSettings /></QueryClientProvider>);
  return calls;
};

it("shows what fits, downloads, tests speed, switches chat and asks before removing", async () => {
  const calls = show(true);
  expect(await screen.findByText("Test GPU, 8.0 GB")).toBeTruthy();
  const cards = within(screen.getByRole("list", { name: "Suggested models" })).getAllByRole("listitem");
  expect(cards[0]!.textContent).toContain("Installed");
  expect((within(cards[2]!).getByRole("button", { name: "Download" }) as HTMLButtonElement).disabled).toBe(true);
  expect(cards[2]!.textContent).toContain("Too big for this PC");
  fireEvent.click(within(cards[1]!).getByRole("button", { name: "Download" }));
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/local-models/pull", body: { name: "qwen3:8b" } }));

  expect(screen.getByRole("progressbar", { name: "Downloading gemma3:4b" }).getAttribute("aria-valuenow")).toBe("25");
  expect(screen.getByText("1.0 GB of 4.0 GB · 25%")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Test speed" }));
  expect(await screen.findByText(/24.5 tokens a second, 1.2s to load \(graphics card\)/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Use in chat" }));
  expect(useChat.getState().modelRef).toBe("ollama:llama3.2:3b");

  fireEvent.click(screen.getByRole("button", { name: "Remove llama3.2:3b" }));
  expect(calls.some((c) => c.url === "/v1/local-models/remove")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Remove 2.0 GB" }));
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/local-models/remove", body: { name: "llama3.2:3b" } }));

  fireEvent.change(screen.getByLabelText("Any model from ollama.com/library"), { target: { value: "mistral:7b" } });
  fireEvent.submit(screen.getByLabelText("Any model from ollama.com/library").closest("form")!);
  await waitFor(() => expect(calls).toContainEqual({ url: "/v1/local-models/pull", body: { name: "mistral:7b" } }));
});

it("explains how to install Ollama when it isn't running", async () => {
  show(false);
  expect(await screen.findByText("Ollama isn't running")).toBeTruthy();
  expect(screen.getByText("winget install Ollama.Ollama")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Suggested models" })).toBeNull();
});
