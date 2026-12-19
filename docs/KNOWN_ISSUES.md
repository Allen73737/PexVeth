# Known Issues

Severity: **critical** blocks release · **major** blocks a milestone · **minor** tracked.

| ID | Severity | Issue | Plan |
|---|---|---|---|
| KI-001 | resolved | ~~MSVC C++ Build Tools were missing, so the Rust runtime could not compile.~~ | Installed 2026-12-01; Rust tests pass (`pnpm test:rust`). |
| KI-002 | major | Dev machine RAM is very constrained (7.6 GB, < 0.5 GB free under normal load). Parallel `tsc` runs crashed with V8 allocation failures. | All gates run with `--workspace-concurrency=1`. A first Rust build will be slow; `profile.dev` uses line-tables-only debug info. |
| KI-003 | minor | Aeonik (commercial) is not bundled; headings fall back to Onest unless Aeonik is installed locally. | Bundle after a licence is purchased and committed (D-006). |
| KI-004 | minor | Anka/Coder (OFL) is not on npm; code text falls back to Cascadia Mono / Consolas unless installed. | Vendor the OFL font files into `frontend/assets/fonts/` (M1). |
| KI-005 | resolved | ~~Custom app commands were callable from any window.~~ | `build.rs` declares every command in an app manifest; each is denied unless granted in `capabilities/default.json` (main window only). |
| KI-006 | minor | Playwright E2E is not set up yet (browser download size vs. free disk). | M1. |
| KI-008 | minor | Backend cold start on PGlite with a fresh data dir took ~80 s under memory pressure (DB ping is 6 ms once up). Dev/test only; production uses PostgreSQL. | Measure again on a quiet machine; consider lazy PGlite init in M1. |
| KI-009 | minor | Zod is in the UI main chunk (via api-contracts), part of the 113 kB gzip. | Evaluate `zod/mini` for client-side schemas in M1. |
| KI-007 | resolved | ~~The backend dev server reads only process env, not `.env`.~~ | Fixed in M1: `server.ts` loads `.env` outside production; real env wins. |
| KI-010 | minor | Sign-in rate limiting is in-process, so it resets on restart and is not shared across backend instances. | Move to a shared store (Postgres or Redis) before multi-instance deployment (M8). |
| KI-011 | minor | Without `AUTH_TOKEN_SECRET` (dev/test), access tokens are signed with an ephemeral key and stop working after a backend restart. Clients recover silently through the refresh token (stored server-side as a digest). Production refuses to start without the secret. | By design for dev. |
| KI-012 | major | The installer is not code-signed, so Windows SmartScreen warns on first run ("Windows protected your PC" → More info → Run anyway). | Buy an Authenticode certificate and set `bundle.windows.certificateThumbprint` (M8 release). |
| KI-013 | minor | Studio's terminal runs each command through `cmd.exe` with streamed output. Running commands accept typed input line by line (prompts, simple REPLs) and `cd` carries over inside the project, but it is not a TTY: full-screen programs (vim, htop) and colour or arrow-key UIs won't work, and programs may buffer output because they see a pipe. | Add a ConPTY-backed terminal (portable-pty + xterm.js). |
| KI-014 | minor | Updates are found by Settings → Updates (checks GitHub releases on request) but installed by running the new installer over the old one (data is kept). Silent in-app install needs signed update bundles. | Generate updater signing keys kept outside the repo, add the Tauri updater plugin, publish signed releases. |
| KI-015 | minor | External agent CLIs (Claude Code CLI, Antigravity CLI) are not supervised by the Agents view yet; it shows the Studio assistant's activity only. | M6 follow-up: run them as separate processes under Job Objects with the same approval model. |
| KI-016 | minor | Undo checkpoints for assistant edits live in memory and are lost when the app closes. Git (Source control panel) remains the durable history. | Persist checkpoints in the local SQLite store. |
| KI-017 | minor | The engine bundle includes Node.js (≈85 MB), so the installer is larger than a pure Rust app. | Evaluate a Node single-executable build or a Rust-native engine later. |
| KI-018 | minor | ~~Projects, Extensions and Integrations were not built.~~ Built in M7 (Projects, Skills, Integrations). Still not built: chat branching, research with citations, virtual models, embeddings and API tool calling. | Roadmap M3/M4 follow-ups. |
| KI-020 | minor | Agent routines run only while PexVeth is open, and keep fixed hours, so a daily routine shifts by an hour when the clocks change. Agents have no voice input and can't control the mouse, keyboard or other apps. | Store a time zone per routine; design a separate permission model before any computer control. |
| KI-019 | minor | MCP servers (D-017) are supported over stdio in the desktop engine, with tools only. Not yet: MCP resources and prompts, remote (HTTP) servers, passing environment variables or secrets to a server (API-key servers need their key in a config file they read), and OS-level sandboxing. A server runs with the user's own Windows permissions. | Store per-server secrets in Credential Manager; add Streamable HTTP servers; run servers under a restricted Job Object or AppContainer. |
| KI-020 | minor | The development server (`pnpm dev:backend`, tsx watch) restarts by killing the process, which can damage the dev PGlite database. If it will not start, move `backend/.data/pglite` aside. The installed app is not affected (D-014). | Use PostgreSQL for long-lived dev data, or a graceful restart hook. |
| KI-021 | minor | The development server applies new migrations only when it restarts; after pulling a migration, restart `pnpm dev:backend`. | By design. |
