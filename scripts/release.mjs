#!/usr/bin/env node
/**
 * Steps of .github/workflows/release.yml:
 *   check    the tag matches the version everywhere it is written
 *   config   src-tauri/release.conf.json, with signing turned on for whichever keys were given
 *   feed     release/: the installer, the update feed (latest.json) the app reads, and the notes
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.env.RELEASE_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
const tauri = join(root, "frontend", "desktop", "src-tauri");
const read = (...p) => readFileSync(join(root, ...p), "utf8");
const tag = process.env.GITHUB_REF_NAME ?? "";
const version = JSON.parse(read("frontend", "desktop", "src-tauri", "tauri.conf.json")).version;

const steps = {
  check() {
    const found = {
      "the tag": tag.replace(/^v/, ""),
      "Cargo.toml": /^version = "(.+)"/m.exec(read("frontend", "desktop", "src-tauri", "Cargo.toml"))?.[1],
      "frontend/desktop/package.json": JSON.parse(read("frontend", "desktop", "package.json")).version,
      "backend/package.json": JSON.parse(read("backend", "package.json")).version,
    };
    const wrong = Object.entries(found).filter(([, v]) => v !== version);
    if (wrong.length) throw new Error(`tauri.conf.json says ${version}, but ${wrong.map(([k, v]) => `${k} says ${v || "nothing"}`).join(" and ")}`);
  },
  config() {
    const updates = !!(process.env.PEXVETH_UPDATER_PUBKEY && process.env.TAURI_SIGNING_PRIVATE_KEY);
    if (!updates) console.log("::warning::No updater keys: this version won't be able to update itself.");
    const thumbprint = process.env.CERTIFICATE_THUMBPRINT;
    const bundle = {
      createUpdaterArtifacts: updates,
      ...(thumbprint ? { windows: { certificateThumbprint: thumbprint, digestAlgorithm: "sha256", timestampUrl: "http://timestamp.digicert.com" } } : {}),
    };
    const plugins = updates ? { plugins: { updater: { pubkey: process.env.PEXVETH_UPDATER_PUBKEY } } } : {};
    writeFileSync(join(tauri, "release.conf.json"), JSON.stringify({ bundle, ...plugins }, null, 2));
  },
  feed() {
    const out = join(root, "release");
    rmSync(out, { recursive: true, force: true });
    mkdirSync(join(out, "files"), { recursive: true });
    const built = join(tauri, "target", "release", "bundle", "nsis");
    const installer = readdirSync(built).find((f) => f.endsWith(`_${version}_x64-setup.exe`));
    if (!installer) throw new Error(`no installer for ${version} in ${built}`);
    cpSync(join(built, installer), join(out, "files", installer));
    // The section for this version, or what is still under "Unreleased".
    const parts = read("CHANGELOG.md").split(/^## /m).slice(1);
    const part = parts.find((p) => p.startsWith(`[${version}]`)) ?? parts.find((p) => /^\[?unreleased/i.test(p)) ?? "";
    const notes = part.split("\n").slice(1).join("\n").trim() || `PexVeth ${version}`;
    writeFileSync(join(out, "notes.md"), notes);
    if (!readdirSync(built).includes(`${installer}.sig`)) return;
    const feed = {
      version,
      notes,
      pub_date: new Date().toISOString(),
      platforms: { "windows-x86_64": { signature: readFileSync(join(built, `${installer}.sig`), "utf8").trim(), url: `https://github.com/Allen73737/PexVeth/releases/download/v${version}/${encodeURIComponent(installer)}` } },
    };
    writeFileSync(join(out, "files", "latest.json"), JSON.stringify(feed, null, 2));
  },
};

const step = steps[process.argv[2]];
if (!step) throw new Error(`usage: release.mjs ${Object.keys(steps).join("|")}`);
step();
