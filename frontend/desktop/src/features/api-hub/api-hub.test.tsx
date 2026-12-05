import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiKeySummary, AuthResponse } from "@pexveth/api-contracts";
import { clearRefreshToken } from "../../services/credentials";
import { __resetSessionForTests, sessionActions, useSession } from "../../stores/session";
import ApiHubWorkspace, { parseBudget, usd } from "./index";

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
  monthlyBudgetUsd: null,
  spentThisMonthUsd: 0,
  unpricedThisMonth: 0,
  ...over,
});

const emptyUsage = {
  from: "2026-11-23T00:00:00Z",
  to: "2026-11-30T00:00:00Z",
  totals: { requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, requestsWithoutUsage: 0, costUsd: 0, requestsWithoutCost: 0 },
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
    expect(createBody).toMatchObject({ name: "Scripts", allowPaid: false, expiresInDays: 90, monthlyBudgetUsd: null });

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

  it("sets a budget when creating a key and rejects invalid amounts", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    let createBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/api-keys") && init?.method === "POST") {
        createBody = JSON.parse(init.body as string);
        return json(201, { key: "pv_live_x", apiKey: key({ monthlyBudgetUsd: 12.5 }) });
      }
      if (url.endsWith("/v1/api-keys")) return json(200, { apiKeys: [] });
      if (url.includes("/v1/usage")) return json(200, emptyUsage);
      throw new Error(`unexpected ${url}`);
    });
    renderHub();
    fireEvent.click(await screen.findByRole("button", { name: "New key" }));
    const form = await screen.findByRole("dialog", { name: "Create API key" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Capped" } });
    fireEvent.change(within(form).getByLabelText("Monthly budget (USD, optional)"), { target: { value: "0" } });
    fireEvent.click(within(form).getByRole("button", { name: "Create key" }));
    expect((await within(form).findByRole("alert")).textContent).toMatch(/at least \$0\.01/);
    expect(createBody).toBeNull();
    fireEvent.change(within(form).getByLabelText("Monthly budget (USD, optional)"), { target: { value: "$12.50" } });
    fireEvent.click(within(form).getByRole("button", { name: "Create key" }));
    await screen.findByRole("dialog", { name: "Your new API key" });
    expect(createBody).toMatchObject({ name: "Capped", monthlyBudgetUsd: 12.5 });
  });

  it("shows spend against the budget and edits it in place", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    let budget: number | null = 5;
    let patchBody: Record<string, unknown> | null = null;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/v1/api-keys/key_1") && init?.method === "PATCH") {
        patchBody = JSON.parse(init.body as string);
        budget = patchBody!.monthlyBudgetUsd as number | null;
        return json(200, { apiKey: key({ monthlyBudgetUsd: budget, spentThisMonthUsd: 5 }) });
      }
      if (url.endsWith("/v1/api-keys")) return json(200, { apiKeys: [key({ monthlyBudgetUsd: budget, spentThisMonthUsd: 5, unpricedThisMonth: 2 })] });
      if (url.includes("/v1/usage")) return json(200, emptyUsage);
      throw new Error(`unexpected ${url}`);
    });
    renderHub();
    const meter = await screen.findByRole("meter", { name: "Scripts budget used" });
    expect(meter.getAttribute("aria-valuetext")).toBe(`${usd(5)} of ${usd(5)}`);
    expect(screen.getByText(/Budget used up/)).toBeTruthy();
    expect(screen.getByText(/2 requests with unknown cost/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Change the monthly budget for Scripts" }));
    const input = screen.getByLabelText("Monthly budget for Scripts in US dollars");
    expect((input as HTMLInputElement).value).toBe("5");
    fireEvent.change(input, { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/of \$20\.00/)).toBeTruthy();
    expect(patchBody).toEqual({ monthlyBudgetUsd: 20 });
    expect(screen.queryByText(/Budget used up/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Change the monthly budget for Scripts" }));
    fireEvent.change(screen.getByLabelText("Monthly budget for Scripts in US dollars"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("No budget")).toBeTruthy();
    expect(patchBody).toEqual({ monthlyBudgetUsd: null });
  });

  it("shows known cost and counts requests whose cost is unknown", async () => {
    fetchMock.mockResolvedValueOnce(json(200, auth));
    await sessionActions.signIn("a@b.co", "pw");
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/api-keys")) return json(200, { apiKeys: [] });
      if (url.includes("/v1/usage"))
        return json(200, { ...emptyUsage, totals: { requests: 3, errors: 0, inputTokens: 10, outputTokens: 5, requestsWithoutUsage: 0, costUsd: 0.000013, requestsWithoutCost: 1 } });
      throw new Error(`unexpected ${url}`);
    });
    renderHub();
    expect(await screen.findByText("Known cost")).toBeTruthy();
    expect(screen.getByText(usd(0.000013))).toBeTruthy();
    expect(screen.getByText(/1 request used a model with no published price/)).toBeTruthy();
  });
});

describe("budget helpers", () => {
  it("parses budgets strictly and keeps tiny costs visible", () => {
    expect(parseBudget("")).toEqual({ ok: true, value: null });
    expect(parseBudget(" $7.256 ")).toEqual({ ok: true, value: 7.26 });
    expect(parseBudget("abc").ok).toBe(false);
    expect(parseBudget("0.001").ok).toBe(false);
    expect(parseBudget("100001").ok).toBe(false);
    expect(usd(0.000013)).not.toBe(usd(0));
    expect(usd(12)).toBe(usd(12.0));
  });
});
