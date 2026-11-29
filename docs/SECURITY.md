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
| Password hashing (scrypt via `node:crypto`, per-user salt) | `backend/auth` | M1 |
| Refresh tokens stored as SHA-256 digests; rotation on use | `backend/auth` | M1 |
| Rate limiting per IP / per key | `backend/security` | M1 / M4 |
| OS-backed secret storage (Windows Credential Manager) for BYOK keys | `src-tauri` (`keyring` crate) | M2 |
| API keys: 256-bit random, shown once, HMAC-SHA256 digest + pepper, constant-time compare | `services/api-key-management` | M4 |
| Path traversal + symlink validation for all FS commands | `src-tauri/src/fs_guard.rs` | M5 |
| Protected files (.env*, *.pem, id_rsa*, credentials*) need explicit grant | `fs_guard` | M5 |
| Command execution permission checks + approval UI | `src-tauri` + Agent permissions | M5 / M6 |
| External agents in separate supervised processes (Job Objects) | `src-tauri/src/agents` | M6 |
| Extension manifest permissions + integrity hash | `services/extensions` | M6 |
| Isolated browser profile for browser tools | `src-tauri` | M6 |
| Audit log for sensitive actions | `audit_events` table | M1+ |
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
