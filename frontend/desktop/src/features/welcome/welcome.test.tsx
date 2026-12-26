import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import type * as Session from "../../stores/session";

let models: object[] = [];
let local: object;
const posted: unknown[] = [];
vi.mock("../chat/api", async (orig) => ({ ...(await orig<object>()), listModels: async () => models }));
vi.mock("../../stores/session", async (orig) => {
  const real = await orig<typeof Session>();
  return { ...real, sessionActions: { ...real.sessionActions, request: async (_p: string, o?: { body?: unknown }) => (o?.body ? void posted.push(o.body) : local) } };
});
const { Welcome } = await import(".");
const { useSession } = await import("../../stores/session");
const { useLayout } = await import("../../stores/layout");

const state = (over: object) => ({
  available: true, running: true, version: "1", installed: [], pulls: [],
  hardware: { totalRamBytes: 1, freeRamBytes: 1, cpuThreads: 4, gpuName: null, vramBytes: null },
  suggested: [
    { name: "big", label: "Big", about: "", downloadBytes: 9e10, kinds: ["chat"], installed: false, fit: "too_big" },
    { name: "small:3b", label: "Small", about: "", downloadBytes: 2e9, kinds: ["chat"], installed: false, fit: "cpu" },
  ],
  ...over,
});
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Welcome /></QueryClientProvider>);
beforeEach(() => {
  models = [];
  local = state({});
  posted.length = 0;
  useLayout.setState({ welcomed: false, activeWorkspace: "studio" });
  useSession.setState({ status: "signed_out" });
});

it("offers a model that fits this PC, shows its download, then starts a chat", async () => {
  show();
  expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
  useSession.setState({ status: "signed_in" });
  fireEvent.click(await screen.findByRole("button", { name: /Download Small/ }));
  local = state({ pulls: [{ name: "small:3b", status: "downloading", completedBytes: 1e9, totalBytes: 2e9, error: null }] });
  expect((await screen.findByRole("status")).textContent).toContain("50%");
  expect(posted).toEqual([{ name: "small:3b" }]);
  models = [{ ref: "ollama:small:3b", locality: "local", freeTier: true }];
  fireEvent.click(screen.getByRole("button", { name: "Check for models" }));
  fireEvent.click(await screen.findByRole("button", { name: "Start your first chat" }));
  expect(useLayout.getState()).toMatchObject({ welcomed: true, activeWorkspace: "chat" });
  await waitFor(() => expect(screen.queryByText("You're ready")).toBeNull());
});

it("does not count a paid model as ready, and says how to get Ollama", async () => {
  models = [{ ref: "custom:x", locality: "cloud", freeTier: false }];
  local = state({ running: false });
  show();
  useSession.setState({ status: "signed_in" });
  expect(await screen.findByText("ollama.com/download")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Set this up later" }));
  expect(useLayout.getState().welcomed).toBe(true);
});

it("stays away from someone who is already signed in", () => {
  useSession.setState({ status: "signed_in" });
  show();
  expect(screen.queryByText("Choose a model")).toBeNull();
  expect(useLayout.getState().welcomed).toBe(true);
});
