import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // PGlite boots a WASM Postgres per context; allow headroom on low-spec machines.
    testTimeout: 60_000,
    hookTimeout: 240_000,
  },
});
