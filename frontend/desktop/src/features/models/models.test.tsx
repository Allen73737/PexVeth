import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelSummary } from "@pexveth/api-contracts";
import { chatKeys } from "../chat/api";
import { useChat } from "../chat/store";
import { useLayout } from "../../stores/layout";
import { contextText, DEFAULT_FILTER, filterModels, ModelBrowser, priceText } from "./ModelBrowser";

const model = (over: Partial<ModelSummary>): ModelSummary => ({
  ref: "x:y",
  provider: "x",
  providerName: "X",
  locality: "cloud",
  providerModelId: "y",
  displayName: "Y",
  capabilities: [],
  contextWindow: null,
  freeTier: false,
  pricing: null,
  ...over,
});

const models = [
  model({ ref: "ollama:llama", provider: "ollama", providerName: "Ollama", locality: "local", providerModelId: "llama3", displayName: "Llama 3", contextWindow: 8_000 }),
  model({ ref: "or:free", providerName: "OpenRouter", providerModelId: "free-1", displayName: "Free One", freeTier: true, contextWindow: 128_000, capabilities: ["tools"] }),
  model({ ref: "or:pricey", providerName: "OpenRouter", providerModelId: "big", displayName: "Big Paid", contextWindow: 1_000_000, pricing: { inputPerMTok: 3, outputPerMTok: 15 }, capabilities: ["vision", "tools"] }),
  model({ ref: "or:cheap", providerName: "OpenRouter", providerModelId: "small", displayName: "Cheap Paid", pricing: { inputPerMTok: 0.1, outputPerMTok: 0.4 } }),
  model({ ref: "or:unpriced", providerName: "OpenRouter", providerModelId: "mystery", displayName: "Mystery" }),
];

describe("filterModels", () => {
  it("filters by words, cost and capability", () => {
    expect(filterModels(models, { ...DEFAULT_FILTER, query: "openrouter paid" }).map((m) => m.ref)).toEqual(["or:pricey", "or:cheap"]);
    expect(filterModels(models, { ...DEFAULT_FILTER, costs: ["Local", "Free"] }).map((m) => m.ref)).toEqual(["or:free", "ollama:llama"]);
    expect(filterModels(models, { ...DEFAULT_FILTER, capability: "vision" }).map((m) => m.ref)).toEqual(["or:pricey"]);
  });

  it("sorts by context and price with unknowns last", () => {
    expect(filterModels(models, { ...DEFAULT_FILTER, sort: "context" }).map((m) => m.ref)).toEqual(["or:pricey", "or:free", "ollama:llama", "or:cheap", "or:unpriced"]);
    expect(filterModels(models, { ...DEFAULT_FILTER, sort: "price" }).map((m) => m.ref)).toEqual(["or:free", "ollama:llama", "or:cheap", "or:pricey", "or:unpriced"]);
  });

  it("formats prices and context honestly", () => {
    expect(priceText(models[0]!)).toBe("Runs on this PC");
    expect(priceText(models[1]!)).toBe("Free");
    expect(priceText(models[2]!)).toBe("$3.00 in · $15.00 out");
    expect(priceText(models[4]!)).toBe("Price not published");
    expect(contextText(null)).toBe("Unknown");
    expect(contextText(128_000)).toBe("128K");
    expect(contextText(1_000_000)).toBe("1M");
  });
});

function renderBrowser() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(chatKeys.models, models);
  render(
    <QueryClientProvider client={client}>
      <ModelBrowser />
    </QueryClientProvider>,
  );
  act(() => useLayout.getState().setModelBrowserOpen(true));
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }),
  );
  useChat.setState({ modelRef: "auto", allowPaid: false });
  useLayout.setState({ activeWorkspace: "studio", modelBrowserOpen: false });
});

describe("model browser", () => {
  it("lists every model and narrows with the cost chips", () => {
    renderBrowser();
    const dialog = screen.getByRole("dialog", { name: "Model browser" });
    expect(within(dialog).getByText(/5 available · 1 local · 1 free · 3 paid/)).toBeTruthy();
    expect(within(dialog).getAllByRole("row")).toHaveLength(6);
    fireEvent.click(within(dialog).getByRole("button", { name: "Free" }));
    expect(within(dialog).getAllByRole("row")).toHaveLength(2);
    expect(within(dialog).getByRole("rowheader", { name: /Free One/ })).toBeTruthy();
  });

  it("chooses a model for Chat, but never a paid one while paid models are off", () => {
    renderBrowser();
    const paidRow = screen.getByRole("rowheader", { name: /Big Paid/ }).closest("tr")!;
    expect(within(paidRow).getByRole("button", { name: "Use in Chat" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/never switches to one on its own/)).toBeTruthy();

    const freeRow = screen.getByRole("rowheader", { name: /Free One/ }).closest("tr")!;
    fireEvent.click(within(freeRow).getByRole("button", { name: "Use in Chat" }));
    expect(useChat.getState().modelRef).toBe("or:free");
    expect(useLayout.getState().activeWorkspace).toBe("chat");
    expect(useLayout.getState().modelBrowserOpen).toBe(false);
  });

  it("allows paid models once the user has turned them on", () => {
    useChat.setState({ allowPaid: true });
    renderBrowser();
    const paidRow = screen.getByRole("rowheader", { name: /Big Paid/ }).closest("tr")!;
    fireEvent.click(within(paidRow).getByRole("button", { name: "Use in Chat" }));
    expect(useChat.getState().modelRef).toBe("or:pricey");
  });
});
