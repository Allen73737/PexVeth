/**
 * Boundary to the Rust local runtime. Every native capability goes through
 * here so the rest of the UI works (with features marked unavailable) in a
 * plain browser during `pnpm dev:web`.
 */
import { invoke } from "@tauri-apps/api/core";

export function isNative(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Mirrors `AppInfo` in src-tauri/src/commands.rs. */
export interface AppInfo {
  version: string;
  tauriVersion: string;
  os: string;
  arch: string;
  localDbSchemaVersion: number;
}

/** Mirrors `CommandError` in src-tauri/src/commands.rs. */
export interface NativeError {
  code: string;
  message: string;
}

export async function getAppInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

export async function getLocalSetting<T>(key: string): Promise<T | null> {
  return invoke<T | null>("get_setting", { key });
}

export async function setLocalSetting(key: string, value: unknown): Promise<void> {
  await invoke("set_setting", { key, value });
}

/** Window controls for the custom title bar. Lazy-imported so browser builds never touch them. */
export async function windowControls() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  return {
    minimize: () => win.minimize(),
    toggleMaximize: () => win.toggleMaximize(),
    close: () => win.close(),
    isMaximized: () => win.isMaximized(),
    onResized: (cb: () => void) => win.onResized(cb),
  };
}

/** Mirrors `Background` in src-tauri/src/background.rs. */
export interface Background {
  enabled: boolean;
  startWithWindows: boolean;
}
export const getBackground = () => invoke<Background>("background_get");
/** Returns what was actually saved. */
export const setBackground = (wanted: Background) => invoke<Background>("background_set", { wanted });

/** Mirrors `EngineStatus` in src-tauri/src/engine.rs. */
export interface EngineStatus {
  state: "running" | "external" | "unavailable" | "stopped" | "failed";
  port: number;
  message: string | null;
}

export async function getEngineStatus(): Promise<EngineStatus> {
  return invoke<EngineStatus>("engine_status");
}

/** Restarts the local engine so it picks up changed provider settings. */
export async function restartEngine(): Promise<EngineStatus> {
  return invoke<EngineStatus>("engine_restart");
}

/** Provider settings fields, mirroring `PROVIDER_FIELDS` in src-tauri/src/credentials.rs. */
export type ProviderField =
  | "groq"
  | "openrouter"
  | "nvidia"
  | "cloudflare_account_id"
  | "cloudflare_api_token"
  | "custom_base_url"
  | "custom_api_key"
  | "custom_name"
  | "custom_image_model"
  | "brave_search"
  | "tavily";

/** Which provider fields are stored. Values are write-only: the runtime never returns them. */
export async function getProviderKeyStatus(): Promise<Record<ProviderField, boolean>> {
  const rows = await invoke<{ field: ProviderField; configured: boolean }[]>("provider_keys_status");
  return Object.fromEntries(rows.map((r) => [r.field, r.configured])) as Record<ProviderField, boolean>;
}

export async function setProviderKey(field: ProviderField, value: string): Promise<void> {
  await invoke("provider_key_set", { field, value });
}

export async function deleteProviderKey(field: ProviderField): Promise<void> {
  await invoke("provider_key_delete", { field });
}
