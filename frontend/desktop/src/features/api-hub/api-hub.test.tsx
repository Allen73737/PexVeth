import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiKeySummary, AuthResponse } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions, useSession } from "../../stores/session";
import ApiHubWorkspace from "./index";

const json = (status: number, body: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const auth: AuthResponse = {
  user: { id: "usr_1", email: "a@b.co", displayName: null, createdAt: "2026-11-01T00:00:00.000Z" },
  tokens: {
    accessToken: "pva.t",
    accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
    refreshToken: "pvr_aaaaaaaaaaaaaaaaaaaa",
    refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    sessionId: "ses_1",
  },
};

const key = (over: Partial<ApiKeySummary> = {}): ApiKeySummary => ({
  id: "key_1",
  name: "Scripts",
  prefix: "pv_live_Ab3d",
  allowedModels: null,
  allowPaid: false,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: "2026-11-30T00:00:00Z",
  ...over,
});

const emptyUsage = {
  from: "2026-11-23T00:00:00Z",
  to: "2026-11-30T00:00:00Z",
  totals: { requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, requestsWithoutUsage: 0 },
  byModel: [],
  recent: [],
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
});
afterEach(() => vi.unstubAllGlobals());

const renderHub = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ApiHubWorkspace />
    </QueryClientProvider>,
  );

describe("API workspace", () => {
  it("asks signed-out users to sign in", () => {
    useSession.setState({ status: "signed_out" });
    renderHub();
    expect(screen.getByText("Sign in to use the PexVeth API")).toBeTruthy();
  });

  it("creates a key, shows it exactly once, and never asks for paid access by default", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    let keys: ApiKeySummary[] = [];
    let createBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/api-keys") && init?.method === "POST") {
        createBody = JSON.parse(init.body as string);
        keys = [key()];
        return json(201, { key: "pv_live_SECRET_shown_once_0000000000000000000000", apiKey: keys[0] });
      }
      if (url.endsWith("/v1/api-keys")) return json(200, { apiKeys: keys });
      if (url.includes("/v1/usage")) return json(200, emptyUsage);
      throw new Error(`unexpected ${url}`);
    });

    renderHub();
    expect(await screen.findByText("No keys yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New key" }));
    const form = await screen.findByRole("dialog", { name: "Create API key" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Scripts" } });
    fireEvent.click(within(form).getByRole("button", { name: "Create key" }));

    const reveal = await screen.findByRole("dialog", { name: "Your new API key" });
    expect(within(reveal).getByText("pv_live_SECRET_shown_once_0000000000000000000000")).toBeTruthy();
    expect(createBody).toMatchObject({ name: "Scripts", allowPaid: false, expiresInDays: 90 });

    fireEvent.click(within(reveal).getByRole("button", { name: "I have saved it" }));
    expect(screen.queryByText(/SECRET_shown_once/)).toBeNull();
    expect(await screen.findByText("pv_live_Ab3d…")).toBeTruthy();
  });

  it("requires confirmation before revoking a key", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    let revoked = false;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/api-keys/key_1") && init?.method === "DELETE") {
        revoked = true;
        return json(204, null);
      }
      if (url.endsWith("/v1/api-keys")) return json(200, { apiKeys: [key(revoked ? { revokedAt: "2026-11-30T01:00:00Z" } : {})] });
      if (url.includes("/v1/usage")) return json(200, emptyUsage);
      throw new Error(`unexpected ${url}`);
    });

    renderHub();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Scripts" }));
    expect(revoked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("Revoked")).toBeTruthy();
    expect(revoked).toBe(true);
  });
});
