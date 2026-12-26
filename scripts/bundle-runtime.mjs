#!/usr/bin/env node
/**
 * Builds the local engine that the Windows app ships and starts itself (D-012):
 *
 *   frontend/desktop/src-tauri/runtime/
 *     node.exe                     the Node.js runtime running this script (MIT, LICENSE copied)
 *     backend/server.mjs           backend bundle (tsup.desktop.config.ts)
 *     backend/sandbox-worker.mjs   the thread that runs workflow code (D-044)
 *     backend/migrations/          SQL migrations
 *     backend/node_modules/@electric-sql/pglite/   embedded PostgreSQL (WASM)
 *
 * Run by `pnpm build:runtime`, and before `pnpm build:desktop`.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backend = join(root, "backend");
const out = join(root, "frontend", "desktop", "src-tauri", "runtime");
const outBackend = join(out, "backend");

const [major] = process.versions.node.split(".").map(Number);
if (major < 22) throw new Error(`Node 22+ is required to build the engine (found ${process.version}).`);

console.log("• bundling backend");
// Empty the folder rather than removing it: a shell or explorer window open inside it locks it.
mkdirSync(out, { recursive: true });
for (const entry of readdirSync(out)) rmSync(join(out, entry), { recursive: true, force: true });
const tsup = join(root, "node_modules", ".bin", process.platform === "win32" ? "tsup.cmd" : "tsup");
execFileSync(existsSync(tsup) ? tsup : "npx", existsSync(tsup) ? ["--config", "tsup.desktop.config.ts"] : ["tsup", "--config", "tsup.desktop.config.ts"], {
  cwd: backend,
  stdio: "inherit",
  shell: process.platform === "win32",
});

console.log("• copying migrations");
cpSync(join(backend, "migrations"), join(outBackend, "migrations"), { recursive: true });

console.log("• copying embedded database (PGlite)");
const requireFromBackend = createRequire(join(backend, "package.json"));
const pgliteEntry = requireFromBackend.resolve("@electric-sql/pglite");
let pgliteDir = dirname(pgliteEntry);
while (!existsSync(join(pgliteDir, "package.json"))) pgliteDir = dirname(pgliteDir);
const pgliteTarget = join(outBackend, "node_modules", "@electric-sql", "pglite");
mkdirSync(dirname(pgliteTarget), { recursive: true });
cpSync(realpathSync(pgliteDir), pgliteTarget, {
  recursive: true,
  filter: (src) => !/[\\/](node_modules|src|test|tests)([\\/]|$)/.test(src.slice(pgliteDir.length)),
});
writeFileSync(join(outBackend, "package.json"), JSON.stringify({ type: "module", private: true }, null, 2));

console.log("• copying Node.js runtime");
cpSync(process.execPath, join(out, process.platform === "win32" ? "node.exe" : "node"));
const nodeLicense = join(dirname(process.execPath), "LICENSE");
if (existsSync(nodeLicense)) cpSync(nodeLicense, join(out, "NODE_LICENSE.txt"));

const version = JSON.parse(readFileSync(join(backend, "package.json"), "utf8")).version;
writeFileSync(join(out, "runtime.json"), JSON.stringify({ engine: version, node: process.version }, null, 2));
console.log(`✓ engine ${version} with Node ${process.version} → ${out}`);
