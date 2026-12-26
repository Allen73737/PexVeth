# Security

Security is a product requirement. This document lists the controls, where
each one is enforced, and its status.

## Trust boundaries

1. **WebView (untrusted-ish).** It renders model output and user content, so
   treat it as an XSS target. It has no direct filesystem, shell or network
   privileges beyond the CSP. Native features are reached only through
   allow-listed Tauri commands.
2. **Local runtime (trusted, privileged).** It validates every argument from
   the WebView: path canonicalisation, workspace-root containment, symlink
   checks, command permission checks.
3. **Backend (trusted).** It authenticates every request and holds the
   platform's provider secrets.
4. **AI providers / MCP servers / extensions / external agents (untrusted).**
   Their output is data, never instructions with privilege.

## Controls

| Control | Enforcement point | Status |
|---|---|---|
| Strict CSP (no remote scripts; connect-src limited to backend + IPC) | `tauri.conf.json` | M0 ✅ |
| Minimal Tauri capabilities (window controls + app commands only) | `src-tauri/capabilities/default.json` | M0 ✅ |
| No provider secrets in frontend | Architecture + review; backend env only | M0 ✅ (by design) |
| Zod validation of env config at boot (fail fast) | `backend/core/config.ts` | M0 ✅ |
| Request body size limit (1 MiB default) | Fastify `bodyLimit` | M0 ✅ |
| Safe error envelope (no stack traces to clients; request id included) | `backend/api/plugins/error-handler.ts` | M0 ✅ |
| Secret redaction in logs | `shared-utils/redact` + pino `redact` paths | M0 ✅ |
| CORS allow-list (Tauri origins + dev server only) | `backend/app.ts` | M0 ✅ |
| Password hashing (scrypt N=2^15 r=8 p=1, 16-byte salt, params stored for upgrade; dummy hash for unknown emails to equalise timing) | `backend/auth/passwords.ts` | M1 ✅ (tested) |
| Refresh tokens: 256-bit random, stored as SHA-256 digest, single-use rotation; replay of a rotated token revokes the session and is audited | `backend/auth/service.ts` | M1 ✅ (tested) |
| Access tokens: HMAC-SHA256 signed, 15 min, session checked on every request so revocation is immediate | `backend/auth/tokens.ts` | M1 ✅ (tested) |
| Desktop refresh token kept in Windows Credential Manager via allow-listed `credential_*` commands; access token in memory only; browser preview keeps the refresh token in `sessionStorage` (survives reload, cleared with the tab; never `localStorage`) | `src-tauri/src/credentials.rs`, `desktop/src/services/credentials.ts` | M1 ✅ (Rust tests) |
| Credentials, tokens and passwords redacted from logs (`*.password`, `*.refreshToken`, `*.accessToken`, `authorization`) | `backend/app.ts` | M1 ✅ |
| Sign-in rate limiting per email+IP (fixed window, in-process) | `backend/auth/rate-limiter.ts` | M1 ✅ (tested; single-instance only, KI-010) |
| Rate limiting per API key | `services/api-key-management` | M4 ✅ (tested) |
| Provider keys (BYOK) in Windows Credential Manager, **write-only** from the WebView: `provider_key_set/delete` store or remove, `provider_keys_status` reports only whether a field is set. Rust passes them to the local engine as environment variables. | `src-tauri/src/credentials.rs` (runtime scope), `commands.rs` | ✅ (Rust tests) |
| Local engine: loopback only (`DEPLOYMENT=desktop` refuses other hosts), signing secrets generated with OS randomness and kept in Credential Manager, minimal environment (no inherited secrets), no console window, exits when the app process is gone | `src-tauri/src/engine.rs`, `backend/core/config.ts`, `backend/server.ts` | ✅ (smoke test + Rust tests) |
| App commands denied unless listed in the build manifest and granted to the main window | `build.rs` (`AppManifest`), `capabilities/default.json` | ✅ (KI-005 resolved) |
| API keys: 256-bit random, shown once (`cache-control: no-store`), HMAC-SHA256 digest with `API_KEY_PEPPER` (required in production), looked up by digest via unique index, identical error for unknown/revoked/expired keys | `services/api-key-management` | M4 ✅ (tested) |
| Per-key model allow-list, paid-model policy (off by default) and rate limit | `services/api-key-management`, `api/routes/gateway.ts` | M4 ✅ (tested) |
| Session tokens and API keys are not interchangeable | `requireAuth` vs gateway `principal()` | M4 ✅ (tested) |
| Model output rendered as React text (no innerHTML); links limited to http(s) with `noopener` | `features/chat/Markdown.tsx` | M3 ✅ (tested) |
| Never silently route to a paid model: fallback excludes paid models unless the user or key opts in | `providers/router.ts` | M2 ✅ (tested) |
| Studio file access only inside folders picked in the native dialog; every path canonicalised and checked to stay inside the root (`..`, absolute paths, drive prefixes and escaping symlinks refused); grants stored under a prefix the WebView cannot write | `src-tauri/src/workspace.rs`, `commands.rs` | M5 ✅ (Rust tests) |
| Atomic saves with conflict detection (refuses to overwrite a file changed on disk); deletes go to the Recycle Bin; 5 MB read/write limits; binary files never sent as text | `workspace.rs` | M5 ✅ (Rust tests) |
| Commands (terminal, Git) only in **trusted** folders, confirmed in a native message box; one line per command (no embedded newlines), bounded length, at most 8 running, whole process tree stopped on cancel and on app exit | `src-tauri/src/runner.rs` | M5 ✅ (Rust tests) |
| Agents using the PC (D-019): native permission for 10 minutes, ended by Esc, Stop or time; protected apps and password fields refused; Enter and risky controls asked natively each time; key allowlist without Windows, Alt, Delete or Space; apps start only from the installed-apps list; the companion window has no control commands | `src-tauri/src/computer.rs`, `companion.rs`, `capabilities/companion.json` | ✅ (6 Rust tests, one against a real window; UI and engine tests) |
| Agent teamwork, look-ups and sharing (D-021): teammates get no tools and no unapproved paid model; look-ups go to fixed hosts only; notes and reminders are checked against their owner; shared files can't grant PC, MCP or paid-model access; the companion page can only pass on a question | `services/agents/{team,look-up,desk}.ts`, `features/agents/share.ts`, `capabilities/companion.json` | ✅ (`agent-powers.test.ts`, `powers.test.tsx`) |
| MCP servers (D-017): desktop engine only (`MCP_ENABLED`, refused for production servers); launch line without shell metacharacters; allowlisted environment only (no provider keys or PexVeth secrets); every tool call needs approval; resources and prompts are picked by the user and shown in the draft before sending (D-056); server-to-client requests (sampling, roots) refused; output untrusted; idle stop and stop on shutdown | `services/extensions/mcp/`, `core/config.ts` | ✅ (7 backend tests against a real stdio server, 4 UI tests) |
| Git staging and branches run `git` directly with fixed arguments (no shell); file paths are checked to stay inside the workspace and passed after `--`; branch names are checked with `git check-ref-format` and may not start with `-`; switching never stashes or discards changes | `runner.rs`, `commands.rs` | ✅ (Rust test against a real repository) |
| Terminal input: only commands the user typed get a stdin; the assistant's commands get none (so a waiting program can't hang a step) and always run at the root. Input is one line at a time (no embedded newlines, ≤ 8,000 characters; the line ending is added natively). The `cd` folder is resolved natively and must stay inside the trusted root | `runner.rs`, `commands.rs` (`process_spawn`, `process_write`), `studio/terminal-cd.ts` | ✅ (Rust + UI tests) |
| Release pages open through one native command that accepts only `https://github.com/Allen73737/PexVeth/releases[/…]` (no `..`, plain characters), via `explorer.exe` without a shell; update checks send no credentials and run only on request | `commands.rs` (`open_release_page`), `services/updates.ts` | ✅ (Rust + unit tests) |
| Chat agent tools: only a fixed server-side set; anything reaching outside PexVeth (`fetch_url`) needs a per-call user approval; fetches refuse non-http(s), credentials in URLs, and loopback/private/link-local/CGNAT addresses after DNS and on every redirect; tool output is labelled untrusted to the model; max 6 steps per reply | `services/chat/tools.ts`, `fetch-url.ts`, `api/agent-stream.ts` | ✅ (9 backend + 5 UI tests) |
| Gateway tool calls are relayed, never executed by PexVeth; tool names and argument sizes are bounded | `api/routes/gateway.ts` | ✅ (tested) |
| AI-proposed edits and commands wait for a click by default, in every folder and after every start. The user can let edits, and plain test/check/build commands, go ahead; the check is a list of what is allowed, not of what is forbidden. Git internals, CI files, editor settings, `package.json`, rule files and secrets always ask. Commands need a trusted folder. Each edit has an undo checkpoint; paths outside the folder are dropped | `features/studio/permissions.ts`, `agent.ts`, `proposals.ts` | ✅ (tested) |
| Studio chats, which quote code, are kept in the app's own storage on this PC (30 per folder, deletable), not in sync or backups | `features/studio/chats.ts` | ✅ |
| Pages, components and diagrams a model wrote run in a sandboxed frame without an origin: no access to the app, the engine, storage or the internet; internet (https only) after a click, per preview | `backend/api/routes/preview.ts`, `features/chat/Preview.tsx` | ✅ (tested in a browser) |
| Text the assistant reads (files, command output) could try to mislead it. It is told to treat it as information, but that is no guarantee: what limits the harm is the row above. **Edit and test** runs code the assistant may have just written, as the option says | `features/studio/agent.ts` | ✅ with this limit |
| The assistant gets the open files, the selection, the project's rule files and its file names; with Autopilot it may also read and search files in the folder | `features/studio/Assistant.tsx` | M6 ✅ |
| Files that usually hold secrets (.env*, *.pem, id_rsa*, …) are never read, searched or sent by the assistant or suggestions, even when open | `features/studio/completion.ts`, `Assistant.tsx` | ✅ (tested) |
| External agents in separate supervised processes (Job Objects) | `src-tauri/src/agents` | M6 |
| Browser for agents (D-049): only the user's Edge or Chrome, driven over a pipe, in its own profile without their usual sign-ins; the first visit to each site and every press that could change something is approved (local addresses too); never passwords, card fields, codes or downloads; page text is untrusted | `services/browser` | ✅ (tested with Chromium) |
| GitHub token sealed in the vault, sent only to `api.github.com`; pull requests are drafts the user submits (D-048) | `services/integrations/github.ts` | ✅ (tested) |
| Language servers (D-051): five known programs, trusted folders only; they can't change files by themselves, and a rename lands unsaved in open editors | `src-tauri/src/lsp.rs`, `features/studio/lsp.ts` | ✅ (Rust and unit tests) |
| Speech (D-052): recordings go to Whisper on this PC if it is running, else to Groq with the user's key, never from one to the other after a failure; sound is never stored | `services/voice` | ✅ (tested) |
| Extension manifest permissions + integrity hash | `services/extensions` | M6 |
| Audit log for sensitive actions (register, login, failed login, logout, session revoke, refresh reuse) | `audit_events` table | M1 ✅ |
| Signed updates (Tauri updater, minisign keys) | `tauri.conf.json` updater | M8 |
| Dependency scanning (`pnpm audit`, `cargo audit`) in CI | `scripts/` | M8 |

## Rules for contributors (and for AI agents working on this repo)

- Never log full API keys, tokens, `Authorization` headers or provider keys.
  Use `redactSecrets()`.
- Never add a Tauri capability broader than the single command you need. No
  `fs:default`, `shell:default` or wildcard scopes.
- Never execute model-generated commands without going through the permission
  layer.
- Do not commit `.env` files. `backend/.env.example` documents variables.

## Reporting

Development stage. Report security issues privately to the maintainer
(alphinfrancis7@gmail.com) until a disclosure policy is published.
