/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json" with { type: "json" };

// Tauri expects a fixed dev port; see src-tauri/tauri.conf.json `build.devUrl`.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: {
    port: 1420,
    strictPort: true,
    host: "localhost",
    // End-to-end tests hold the page to the installed app's rules.
    ...(process.env.E2E_PAGE_RULES ? { headers: { "Content-Security-Policy": process.env.E2E_PAGE_RULES } } : {}),
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "chrome120", // WebView2 is evergreen Chromium
    sourcemap: false,
    rollupOptions: { input: ["index.html", "companion.html"] },
    chunkSizeWarningLimit: 600,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    testTimeout: 30_000,
  },
});
