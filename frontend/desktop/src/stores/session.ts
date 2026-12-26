import { create } from "zustand";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  AuthResponseSchema,
  type AuthResponse,
  type DeviceInfo,
  type UserProfile,
} from "@pexveth/api-contracts";
import { ApiError, apiRequest, type RequestOptions } from "../services/api";
import { BACKEND_URL } from "../services/backend";
import { clearRefreshToken, loadRefreshToken, saveRefreshToken } from "../services/credentials";
import { isNative } from "../services/native";

/**
 * Account session. Accounts are optional: local features work signed out.
 * The access token is held in memory only and is never persisted or logged.
 */
export type SessionStatus = "restoring" | "signed_out" | "signed_in";

interface SessionState {
  status: SessionStatus;
  user: UserProfile | null;
  sessionId: string | null;
  /** Shown when restoring a saved session failed for a reason other than expiry. */
  restoreError: string | null;
}

export const useSession = create<SessionState>()(() => ({
  status: "restoring",
  user: null,
  sessionId: null,
  restoreError: null,
}));

let accessToken: string | null = null;
let accessExpiresAt = 0;
let refreshInFlight: Promise<void> | null = null;

function currentDevice(): DeviceInfo {
  return isNative()
    ? { name: "PexVeth for Windows", platform: "windows", appVersion: __APP_VERSION__ }
    : { name: "Browser preview", platform: "web", appVersion: __APP_VERSION__ };
}

async function adopt(response: unknown): Promise<void> {
  const { user, tokens }: AuthResponse = AuthResponseSchema.parse(response);
  await saveRefreshToken(tokens.refreshToken);
  accessToken = tokens.accessToken;
  accessExpiresAt = Date.parse(tokens.accessTokenExpiresAt);
  useSession.setState({ status: "signed_in", user, sessionId: tokens.sessionId, restoreError: null });
}

async function forget(): Promise<void> {
  accessToken = null;
  accessExpiresAt = 0;
  useSession.setState({ status: "signed_out", user: null, sessionId: null });
  try {
    await clearRefreshToken();
  } catch {
    // A stale credential is harmless: the server rejects it and we clear again next time.
  }
}

/** Exchange the stored refresh token. Concurrent callers share one request (tokens are single-use). */
function refresh(): Promise<void> {
  refreshInFlight ??= (async () => {
    try {
      const token = await loadRefreshToken();
      if (!token) {
        await forget();
        return;
      }
      await adopt(await apiRequest(API_PATHS.authRefresh, { method: "POST", body: { refreshToken: token } }));
    } catch (err) {
      if (err instanceof ApiError && err.code === "unauthenticated") await forget();
      else throw err;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export const sessionActions = {
  /** Called once at startup. Network failures keep the saved session for a later retry. */
  async restore(): Promise<void> {
    try {
      await refresh();
      if (useSession.getState().status === "restoring") useSession.setState({ status: "signed_out" });
    } catch (err) {
      accessToken = null;
      useSession.setState({
        status: "signed_out",
        restoreError: err instanceof Error ? err.message : "Could not restore your session",
      });
    }
  },

  async signIn(email: string, password: string): Promise<void> {
    await adopt(await apiRequest(API_PATHS.authLogin, { method: "POST", body: { email, password, device: currentDevice() } }));
  },

  async register(email: string, password: string, displayName?: string): Promise<void> {
    const body = { email, password, device: currentDevice(), ...(displayName ? { displayName } : {}) };
    await adopt(await apiRequest(API_PATHS.authRegister, { method: "POST", body }));
  },

  /** Spends a recovery code to set a new password, and signs in. */
  async recover(email: string, code: string, newPassword: string): Promise<void> {
    await adopt(await apiRequest(API_PATHS.authRecover, { method: "POST", body: { email, code, newPassword, device: currentDevice() } }));
  },

  async signOut(): Promise<void> {
    try {
      if (accessToken) await apiRequest(API_PATHS.authLogout, { method: "POST", accessToken });
    } catch {
      // Signing out locally must always succeed, even offline; the server session simply expires.
    } finally {
      await forget();
    }
  },

  /**
   * Authenticated raw fetch for streaming endpoints. Same refresh rules as `request`, but the
   * Response is returned unread so the caller can consume the body as a stream.
   */
  async fetchStream(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    if (useSession.getState().status !== "signed_in") throw new ApiError("unauthenticated", "Sign in to continue", 401);
    if (!accessToken || Date.now() > accessExpiresAt - 30_000) await refresh();
    const go = () =>
      fetch(`${BACKEND_URL}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${accessToken ?? ""}` },
        body: JSON.stringify(body),
        signal,
      });
    let res: Response;
    try {
      res = await go();
      if (res.status === 401) {
        await refresh();
        if (!accessToken) throw new ApiError("unauthenticated", "Session expired. Sign in again.", 401);
        res = await go();
      }
    } catch (err) {
      if (signal.aborted || err instanceof ApiError) throw err;
      throw new ApiError("network_error", "Cannot reach the PexVeth service. Check that it is running.", 0);
    }
    if (!res.ok) {
      const envelope = ApiErrorEnvelopeSchema.safeParse(await res.json().catch(() => null));
      if (envelope.success) {
        const e = envelope.data.error;
        throw new ApiError(e.code, e.message, res.status, e.requestId, e.details);
      }
      throw new ApiError("invalid_response", `Request failed (HTTP ${res.status}).`, res.status);
    }
    return res;
  },

  /** Authenticated call: refreshes the access token when it is about to expire or is rejected once. */
  async request<T>(path: string, opts: Omit<RequestOptions, "accessToken"> = {}): Promise<T> {
    if (useSession.getState().status !== "signed_in") throw new ApiError("unauthenticated", "Sign in to continue", 401);
    if (!accessToken || Date.now() > accessExpiresAt - 30_000) await refresh();
    try {
      return await apiRequest<T>(path, { ...opts, accessToken });
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== "unauthenticated") throw err;
      await refresh();
      if (!accessToken) throw err;
      return apiRequest<T>(path, { ...opts, accessToken });
    }
  },
};

/** Test-only reset; module state otherwise survives between tests. */
export function __resetSessionForTests(): void {
  accessToken = null;
  accessExpiresAt = 0;
  refreshInFlight = null;
  useSession.setState({ status: "restoring", user: null, sessionId: null, restoreError: null });
}
