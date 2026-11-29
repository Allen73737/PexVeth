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
