import { readFileSync } from "node:fs";
import { defineConfig } from "@playwright/test";

/** End-to-end tests: the real page in a browser, against the real engine with a throwaway database. */
const web = "http://localhost:1421";
const engine = "http://127.0.0.1:7411";
/** The installed app's rules for what a page may load, so what they would block fails here too. */
const { csp } = (JSON.parse(readFileSync("frontend/desktop/src-tauri/tauri.conf.json", "utf8")) as { app: { security: { csp: string } } }).app.security;
const rules = csp
  .replaceAll("http://127.0.0.1:7410", engine)
  // The development server needs these two; the installed app has neither.
  .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("connect-src", "connect-src ws://localhost:1421");

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 45_000,
  // They share one engine, but each makes its own account.
  workers: process.env.CI ? 1 : 2,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: web, actionTimeout: 10_000, viewport: { width: 1360, height: 860 }, trace: "retain-on-failure", launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] } },
  webServer: [
    { command: "pnpm --filter @pexveth/backend exec tsx ../tests/e2e/engine.ts", url: `${engine}/health`, env: { E2E_ENGINE_PORT: "7411", E2E_WEB_ORIGIN: web }, reuseExistingServer: false },
    { command: "pnpm --filter @pexveth/desktop exec vite --port 1421", url: web, env: { VITE_BACKEND_URL: engine, E2E_PAGE_RULES: rules }, reuseExistingServer: false },
  ],
});
