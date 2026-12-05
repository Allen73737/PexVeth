import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse, ModelSummary } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions } from "../../stores/session";
import { CompareView, tokensPerSecond } from "./Compare";
import { useChat } from "./store";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const auth: AuthResponse = {
  user: { id: "usr_1", email: "a@b.co", displayName: null, createdAt: "2026-12-01T00:00:00.000Z" },
  tokens: {
    accessToken: "pva.t",
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: "pvr_aaaaaaaaaaaaaaaaaaaa",
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    sessionId: "ses_1",
  },
};
const model = (ref: string, name: string, freeTier = true): ModelSummary => ({
  ref,
  provider: ref.split(":")[0]!,
  providerName: "Groq",
  locality: "cloud",
  providerModelId: ref.split(":")[1]!,
  displayName: name,
  capabilities: ["chat"],
  contextWindow: 8192,
  freeTier,
  pricing: null,
});
const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const usage = { inputTokens: 5, outputTokens: 40, source: "provider_reported" as const };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
  fetchMock.mockResolvedValueOnce(json(200, auth));
  await sessionActions.signIn("a@b.co", "pw");
});
afterEach(() => vi.unstubAllGlobals());

describe("compare models", () => {
  it("runs one prompt on two models side by side and keeps the chosen answer as a chat", async () => {
    let compareBody: Record<string, unknown> | null = null;
    let createBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/models")) return json(200, { models: [model("groq:fast", "Fast Model"), model("openrouter:big", "Big Model", false)] });
      if (url.endsWith("/v1/chat/compare")) {
        compareBody = JSON.parse(init!.body as string);
        return sse([
          { type: "lane", lane: 0, event: { type: "route", model: "groq:fast", provider: "groq", displayName: "Fast Model", attempt: 1, reason: "selected" } },
          { type: "lane", lane: 1, event: { type: "route", model: "openrouter:big", provider: "openrouter", displayName: "Big Model", attempt: 1, reason: "selected" } },
          { type: "lane", lane: 0, event: { type: "delta", text: "Short answer." } },
          { type: "lane", lane: 1, event: { type: "delta", text: "A longer, detailed answer." } },
          { type: "lane", lane: 0, event: { type: "done", finishReason: "stop", usage, latencyMs: 800 } },
          { type: "lane", lane: 1, event: { type: "error", code: "rate_limited", message: "The provider is rate limiting requests.", retryable: true } },
          { type: "compare_done" },
        ]);
      }
      if (url.endsWith("/v1/conversations") && init?.method === "POST") {
        createBody = JSON.parse(init.body as string);
        return json(201, { conversation: { id: "cnv_kept", title: "Explain closures", modelRef: "groq:fast", pinned: false, projectId: null, createdAt: "x", updatedAt: "x" } });
      }
      if (url.endsWith("/v1/conversations")) return json(200, { conversations: [] });
      throw new Error(`unexpected ${url}`);
    });

    const onClose = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <CompareView onClose={onClose} />
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Fast Model/ }));
    expect((screen.getByRole("button", { name: /^Compare/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Big Model/ }));
    fireEvent.change(screen.getByLabelText("Prompt to compare"), { target: { value: "Explain closures" } });
    fireEvent.click(screen.getByRole("button", { name: /^Compare/ }));

    expect(await screen.findByText("Short answer.")).toBeTruthy();
    expect(screen.getByText("A longer, detailed answer.")).toBeTruthy();
    expect(screen.getByText("The provider is rate limiting requests.")).toBeTruthy();
    expect(compareBody).toEqual({ prompt: "Explain closures", models: ["groq:fast", "openrouter:big"] });
    expect(screen.getByText(/total 0\.8s · 40 tokens · 50 tok\/s/)).toBeTruthy();

    // Only the finished answer can be kept.
    const keep = await screen.findAllByRole("button", { name: "Keep this answer" });
    expect(keep).toHaveLength(1);
    fireEvent.click(keep[0]!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(createBody).toEqual({ seed: { user: "Explain closures", assistant: "Short answer.", modelRef: "groq:fast" } });
    expect(useChat.getState().activeId).toBe("cnv_kept");
  });

  it("reports speed only from provider-reported tokens", () => {
    expect(tokensPerSecond({ outputTokens: 100, latencyMs: 2000 })).toBe(50);
    expect(tokensPerSecond({ outputTokens: null, latencyMs: 2000 })).toBeNull();
  });
});
