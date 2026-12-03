import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { AuthResponse } from "@pexveth/api-contracts";
import { AccountMenu, initials } from "../components/AccountMenu";
import { Toaster } from "../components/Toaster";
import { ApiError, apiRequest } from "../services/api";
import { clearRefreshToken } from "../services/credentials";
import { useNotifications } from "../stores/notifications";
import { __resetSessionForTests, sessionActions, useSession } from "../stores/session";

function authResponse(overrides: Partial<AuthResponse["tokens"]> = {}): AuthResponse {
  return {
    user: { id: "usr_1", email: "ada@example.com", displayName: "Ada Lovelace", createdAt: "2026-11-01T00:00:00.000Z" },
    tokens: {
      accessToken: "pva.access.one",
      accessTokenExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      refreshToken: "pvr_refresh_one_aaaaaaaaaaaaaaaa",
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      sessionId: "ses_1",
      ...overrides,
    },
  };
}

function json(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "x-request-id": "req_test_123" },
  });
}

const envelope = (code: string, message: string, details?: object) => ({
  error: { code, message, requestId: "req_test_123", ...(details ? { details } : {}) },
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  __resetSessionForTests();
  await clearRefreshToken();
  useNotifications.setState({ items: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiRequest", () => {
  it("maps the error envelope to ApiError with code, message and request id", async () => {
    fetchMock.mockResolvedValueOnce(json(409, envelope("conflict", "An account with this email already exists")));
    const err = await apiRequest("/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "conflict", status: 409, requestId: "req_test_123" });
  });

  it("reports network failures without leaking internals", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(apiRequest("/x")).rejects.toMatchObject({ code: "network_error", status: 0 });
  });

  it("rejects non-JSON error bodies as invalid_response", async () => {
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    await expect(apiRequest("/x")).rejects.toMatchObject({ code: "invalid_response", status: 502 });
  });
});

describe("session", () => {
  it("restores to signed_out when no refresh token is stored, without calling the network", async () => {
    await sessionActions.restore();
    expect(useSession.getState().status).toBe("signed_out");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs in, sends the device, and attaches the bearer token to authenticated calls", async () => {
    fetchMock.mockResolvedValueOnce(json(200, authResponse()));
    await sessionActions.signIn("ada@example.com", "a-strong-password");
    expect(useSession.getState()).toMatchObject({ status: "signed_in", sessionId: "ses_1" });
    const loginBody = JSON.parse(fetchMock.mock.calls[0]?.[1].body as string);
    expect(loginBody.device.platform).toBe("web");

    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    await sessionActions.request("/v1/thing");
    expect(fetchMock.mock.calls[1]?.[1].headers.authorization).toBe("Bearer pva.access.one");
  });

  it("refreshes once on 401 and retries, sharing one refresh between concurrent calls", async () => {
    fetchMock.mockResolvedValueOnce(json(200, authResponse()));
    await sessionActions.signIn("ada@example.com", "pw-pw-pw-pw");

    const refreshed = authResponse({ accessToken: "pva.access.two", refreshToken: "pvr_refresh_two_bbbbbbbbbbbbbbbb" });
    let refreshCalls = 0;
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith("/v1/auth/refresh")) {
        refreshCalls++;
        return json(200, refreshed);
      }
      const auth = (init.headers as Record<string, string>).authorization;
      return auth === "Bearer pva.access.two" ? json(200, { ok: true }) : json(401, envelope("unauthenticated", "expired"));
    });

    const results = await Promise.all([sessionActions.request("/v1/a"), sessionActions.request("/v1/b")]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(refreshCalls).toBe(1);
  });

  it("signs out locally when the refresh token is rejected", async () => {
    fetchMock.mockResolvedValueOnce(json(200, authResponse()));
    await sessionActions.signIn("ada@example.com", "pw-pw-pw-pw");
    fetchMock.mockImplementation(async () => json(401, envelope("unauthenticated", "Session expired. Sign in again.")));
    await expect(sessionActions.request("/v1/a")).rejects.toMatchObject({ code: "unauthenticated" });
    expect(useSession.getState().status).toBe("signed_out");
  });

  it("keeps the saved session and reports the problem when restore hits a network error", async () => {
    fetchMock.mockResolvedValueOnce(json(200, authResponse()));
    await sessionActions.signIn("ada@example.com", "pw-pw-pw-pw");
    __resetSessionForTests();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await sessionActions.restore();
    expect(useSession.getState().status).toBe("signed_out");
    expect(useSession.getState().restoreError).toMatch(/Cannot reach/);
  });

  it("sign out always clears local state, even when the server is unreachable", async () => {
    fetchMock.mockResolvedValueOnce(json(200, authResponse()));
    await sessionActions.signIn("ada@example.com", "pw-pw-pw-pw");
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await sessionActions.signOut();
    expect(useSession.getState().status).toBe("signed_out");
    fetchMock.mockClear();
    await sessionActions.restore();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("account UI", () => {
  const renderWithClient = (ui: ReactElement) =>
    render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

  it("computes initials from name or email", () => {
    expect(initials("Ada Lovelace", "x@y.z")).toBe("AL");
    expect(initials(null, "grace.hopper@navy.mil")).toBe("GH");
    expect(initials("  ", "zed@x.io")).toBe("ZE");
  });

  it("signs in through the dialog, shows the avatar, and announces success", async () => {
    useSession.setState({ status: "signed_out" });
    renderWithClient(
      <>
        <AccountMenu />
        <Toaster />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a-strong-password" } });
    fetchMock.mockResolvedValueOnce(json(200, authResponse()));
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);

    expect(await screen.findByRole("button", { name: "Account: Ada Lovelace" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Signed in");
  });

  it("shows the server's message and clears the password on failure", async () => {
    useSession.setState({ status: "signed_out" });
    renderWithClient(<AccountMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
    const password = screen.getByLabelText("Password") as HTMLInputElement;
    fireEvent.change(password, { target: { value: "wrong-password" } });
    fetchMock.mockResolvedValueOnce(json(401, envelope("unauthenticated", "Email or password is incorrect")));
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);

    expect((await screen.findByRole("alert")).textContent).toBe("Email or password is incorrect");
    expect(password.value).toBe("");
  });

  it("blocks short passwords on registration before calling the server", async () => {
    useSession.setState({ status: "signed_out" });
    renderWithClient(<AccountMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create an account" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "short" } });
    fireEvent.submit(screen.getByRole("dialog").querySelector("form") as HTMLFormElement);
    expect((await screen.findByRole("alert")).textContent).toMatch(/at least 10 characters/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("notifications", () => {
  it("auto-dismisses success toasts but keeps errors until dismissed", async () => {
    vi.useFakeTimers();
    try {
      render(<Toaster />);
      act(() => {
        useNotifications.getState().notify({ tone: "success", title: "Saved" });
        useNotifications.getState().notify({ tone: "error", title: "Broke" });
      });
      expect(screen.getByText("Saved")).toBeTruthy();
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.queryByText("Saved")).toBeNull();
      expect(screen.getByRole("alert").textContent).toContain("Broke");
      fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
      expect(screen.queryByText("Broke")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("caps the stack so old notifications drop off", () => {
    for (let i = 0; i < 6; i++) useNotifications.getState().notify({ title: `n${i}` });
    expect(useNotifications.getState().items.map((n) => n.title)).toEqual(["n2", "n3", "n4", "n5"]);
  });
});
