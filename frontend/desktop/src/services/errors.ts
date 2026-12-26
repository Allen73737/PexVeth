/** The page's own errors go to app.log on this PC (D-042), so a problem can be looked at later. Nothing is sent. */
import { invoke } from "@tauri-apps/api/core";
import { isNative } from "./native";

const MAX_PER_RUN = 100;
let written = 0;
let last = "";

export function logError(source: string, error: unknown, detail = ""): void {
  const text = `${source}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}${detail}`;
  // A render loop can fail thousands of times a second; one entry says enough.
  if (!isNative() || text === last || written >= MAX_PER_RUN) return;
  last = text;
  written++;
  void invoke("log_write", { level: "error", message: text }).catch(() => {});
}

export function catchErrors(target: Window = window): void {
  target.addEventListener("error", (e) => logError("page", e.error ?? e.message));
  target.addEventListener("unhandledrejection", (e) => logError("promise", e.reason));
}
