import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthResponse, ModelAlias, ModelSummary } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions } from "../../stores/session";
import { AliasesPanel, move } from "./Aliases";

const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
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
const model = (ref: string, name: string): ModelSummary => ({
  ref, provider: ref.split(":")[0]!, providerName: "P", locality: "cloud", providerModelId: ref.split(":")[1]!, displayName: name, capabilities: ["chat"], contextWindow: null, freeTier: true, pricing: null,
});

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

describe("model aliases panel", () => {
  it("builds an ordered chain and creates the alias", async () => {
    let aliases: ModelAlias[] = [];
    let created: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/models")) return json(200, { models: [model("groq:llama", "Groq Llama"), model("openrouter:llama", "OpenRouter Llama")] });
      if (url.endsWith("/v1/model-aliases") && init?.method === "POST") {
        created = JSON.parse(init.body as string);
        const a = { id: "mal_1", name: "fast", description: "", models: ["openrouter:llama", "groq:llama"], createdAt: "x", updatedAt: "x" };
        aliases = [a];
        return json(201, { alias: a });
      }
      if (url.endsWith("/v1/model-aliases")) return json(200, { aliases });
      throw new Error(`unexpected ${url}`);
    });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AliasesPanel />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "New alias" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Fast" } });
    fireEvent.click(await screen.findByRole("button", { name: /Groq Llama/ }));
    fireEvent.click(screen.getByRole("button", { name: /OpenRouter Llama/ }));
    fireEvent.click(screen.getByRole("button", { name: "Move openrouter:llama up" }));
    fireEvent.click(screen.getByRole("button", { name: "Create alias" }));
    await waitFor(() => expect(created).not.toBeNull());
    expect(created).toEqual({ name: "fast", description: "", models: ["openrouter:llama", "groq:llama"] });
    expect(await screen.findByText("openrouter:llama")).toBeTruthy();
  });

  it("moves items within bounds", () => {
    expect(move(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });
});
