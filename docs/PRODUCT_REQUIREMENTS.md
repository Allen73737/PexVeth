# Product Requirements: PexVeth

**Brand:** PexVeth · **Tagline:** Intelligence, engineered to work.
**Description:** An intelligent engineering ecosystem.

This is a condensed, testable form of the master build brief. Each bullet
should map to at least one automated test or a recorded manual check before
it is marked done.

## Principles
1. Three equal products (Chat, Studio, API) in one Windows app, sharing infrastructure without tight coupling.
2. Real software. No placeholder buttons, fabricated responses, fake analytics or mock data in production paths.
3. Honest capability. The UI reflects what a provider or model actually supports, and every fallback is visible.
4. Safe by default. Permissions are explicit, risky actions need approval, and secrets never reach the frontend.
5. Lightweight. Built for a 4-core / 8 GB machine: low idle RAM, lazy loading, no auto-started local models.
6. Windows first, platform-neutral contracts (future Android and web).

## Chat (M3)
- Conversations: history, search, folders, rename/archive/delete, pin, tabs, temporary chats, per-chat instructions.
- Messaging: streaming, stop, regenerate, edit-and-resend, branching, copy, export; Markdown, code highlighting, tables.
- Models: provider-independent selector driven by the capability catalog.
- Routing: task categories (chat, reasoning, coding, review, debug, research, summarise, vision, image-gen, audio, embeddings, structured). The router weighs capability, user choice, availability, rate limits, quotas, latency, reliability, preferences and cost. **Paid models are never used when paid usage is disabled.**
- Fallback: health checks, retries with jittered exponential backoff, circuit breakers, cooldown, timeouts, failure classification. Permanent errors are never retried. Fallback is always shown to the user.
- Capabilities (where providers support them): web research with real citations, PDF/DOCX/TXT/CSV/XLSX/code analysis, vision, image generation, transcription, voice, structured output, long-context.
- Advanced: Model Arena, parallel answers, synthesis with attribution, Research Workspace, Prompt Library, Custom Assistants, project-aware chats, Artifacts Workspace, Task Queue, Chat→Studio handoff.
- Files: type and size validation, extraction pipeline, preview, secure temp storage, deletion. Uploads are never executed.

## Studio (M5–M6)
- Monaco editor, tabs, explorer, cross-file search and replace, navigation, diagnostics, diff, file operations, Git status decorations.
- Terminal: PowerShell, CMD, Git Bash (when present), configurable shells, streaming, cancel, exit codes, logs, permission-gated.
- Git: status, diff, stage/unstage, commit, branches, pull/push (push only with authorization), history, conflicts. Destructive operations need confirmation.
- Agent modes: Ask, Plan, Agent, Debug, Review, Architect, with configurable autonomy and safe defaults.
- Native agent with tool-based execution through the permission layer.
- External agents: Claude Code CLI, Antigravity CLI and custom CLIs. Discovery, version, auth status, launch, supervised process, logs, streaming, cancel, exit code, resource use. Crash isolation. Vendor auth is never bypassed.
- Agent Control Center: list, pause/resume/stop/retry, logs, changes, approvals, checkpoints.
- Permissions: read, write, delete, exec, install, network, browser, git, commit, push, deploy, secrets. Protected sensitive files; path traversal and symlink protection.
- Extensibility: Skills (SKILL.md), MCP over stdio and HTTP (tool discovery, schemas, per-tool enable, assignment, health, logs), extensions, hooks, agent profiles.
- Browser tools in an isolated profile. Payments, publishing and sensitive account actions are never done silently.

## API Hub (M4)
- Dashboard from real usage data only.
- Keys: create, name, expiry, revoke, rotate, model restrictions, quotas, scopes, last-used, per-key usage. High-entropy keys shown once, stored as a digest, compared in constant time, never logged.
- Gateway: `POST /v1/chat/completions` (OpenAI-compatible subset, documented), `GET /v1/models`, auth, validation, routing, fallback, SSE streaming, metering, rate limits, normalised errors, request IDs.
- Virtual models (aliases resolving to routing policies).
- Usage: provider-reported vs estimated tokens kept separate, and tokens are never invented.
- Playground, docs, SDK examples, model catalog. Never advertise "unlimited free inference".

## Shared platform
- Projects (M5/M7) with isolated context; memory (global / project / agent-run / external references) that users can inspect, edit and disable.
- Integrations framework (API, OAuth, MCP, Git, CLI, custom). Inspecting a public website is distinct from authenticated access.
- Extensions marketplace with manifest, permissions, integrity verification.
- Accounts: sign up/in/out, reset, verify, sessions, devices, refresh, optional 2FA; dev-auth mode clearly separated.
- Settings: the 26 sections listed in the brief §15.

## Definition of done (release)
See the master brief §25. The beta ships only when every Chat, Studio, API
and Platform criterion has evidence in `TESTING.md` and no critical issue
remains in `KNOWN_ISSUES.md`.
