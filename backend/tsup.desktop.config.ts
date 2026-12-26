import { defineConfig } from "tsup";

/**
 * The desktop engine bundle (D-012): one ESM file with every dependency inlined, so the installer
 * ships no node_modules tree. PGlite stays external because it loads its WASM and data files
 * relative to its own module; scripts/bundle-runtime.mjs copies that package beside the bundle.
 * `pg` is bundled too: drizzle's Postgres driver imports it statically, although the desktop engine
 * always uses the embedded database.
 */
export default defineConfig({
  entry: { server: "server.ts", "sandbox-worker": "services/workflows/sandbox-worker.mjs" },
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "../frontend/desktop/src-tauri/runtime/backend",
  clean: true,
  sourcemap: false,
  minify: true,
  splitting: false,
  noExternal: [/^(?!@electric-sql\/pglite).*/],
  external: ["@electric-sql/pglite"],
  outExtension: () => ({ js: ".mjs" }),
  // Bundled CommonJS dependencies (Fastify, pino) call require() for Node built-ins.
  banner: { js: 'import { createRequire as __pvRequire } from "node:module"; const require = __pvRequire(import.meta.url);' },
});
