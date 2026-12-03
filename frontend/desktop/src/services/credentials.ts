/**
 * Where the refresh token lives between launches.
 *
 * - Desktop: Windows Credential Manager, through the Rust runtime (`credential_*` commands).
 *   The token never touches localStorage or any file the WebView can read.
 * - Browser preview (`pnpm dev:web`): `sessionStorage`, so a reload keeps you signed in but closing
 *   the tab signs you out. Never `localStorage`. The strict CSP (no inline or remote scripts) limits
 *   who could read it; the desktop app never uses web storage for tokens.
 */
import { invoke } from "@tauri-apps/api/core";
import { isNative } from "./native";

const REFRESH_TOKEN_KEY = "auth.refresh_token";

const SESSION_KEY = "pexveth.refresh";

/** sessionStorage can be unavailable (privacy modes); fall back to memory then. */
let memoryToken: string | null = null;
const session = {
  get: () => {
    try {
      return sessionStorage.getItem(SESSION_KEY);
    } catch {
      return memoryToken;
    }
  },
  set: (v: string | null) => {
    memoryToken = v;
    try {
      if (v === null) sessionStorage.removeItem(SESSION_KEY);
      else sessionStorage.setItem(SESSION_KEY, v);
    } catch {
      // memory fallback already updated
    }
  },
};

export async function loadRefreshToken(): Promise<string | null> {
  if (!isNative()) return session.get();
  return invoke<string | null>("credential_get", { key: REFRESH_TOKEN_KEY });
}

export async function saveRefreshToken(token: string): Promise<void> {
  if (!isNative()) {
    session.set(token);
    return;
  }
  await invoke("credential_set", { key: REFRESH_TOKEN_KEY, value: token });
}

export async function clearRefreshToken(): Promise<void> {
  if (!isNative()) {
    session.set(null);
    return;
  }
  await invoke("credential_delete", { key: REFRESH_TOKEN_KEY });
}
