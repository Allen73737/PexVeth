# Development Roadmap

A milestone is complete only with evidence: typecheck, lint, tests and build
all pass, and every item below is ✅ with a test or a manual verification
note. ⏳ means in progress, ⬜ means not started.

## Milestone 0: Discovery and architecture ⏳
- ✅ Environment inspection (see `TESTING.md` §Environment)
- ✅ Repository with frontend / backend / packages separation
- ✅ Architecture, decisions, DB design, security, design-system docs
- ✅ Shared packages: types, schemas, utils, provider contract, API contract
- ✅ Design tokens + base components
- ✅ Backend dev environment: Fastify, Zod config, PGlite, Drizzle, migrations
- ✅ Local SQLite foundation in the Rust runtime (code)
- ⏳ First Windows desktop dev build (Rust installed; MSVC Build Tools blocked on UAC, KI-001)
- ✅ Initial test suite: 62 tests green; typecheck, lint and build green (see TESTING.md)

## Milestone 1: Desktop foundation ⬜
- Shell: custom title bar ✅(M0), nav rail ✅(M0), command palette ✅(M0),
  status bar ✅(M0), resizable panels, notifications, account menu
- Dev-mode auth + production auth design; sessions, devices
- Settings framework (all sections registered, Appearance working ✅)
- Structured logging to file (Rust + backend), diagnostics page
- Update architecture (Tauri updater config, key management doc)
- Playwright E2E harness against `dev:web`

## Milestone 2: Shared AI infrastructure ⬜
Provider registry; adapters (Groq, OpenRouter, NVIDIA NIM, Cloudflare Workers
AI, Ollama, LM Studio, OpenAI-compatible); model catalog with capability
flags; router; streaming abstraction (SSE); fallback engine (retry + jittered
backoff ✅ util, circuit breaker, cooldown); quotas; contract test suite run
against every adapter with recorded fixtures.

## Milestone 3: PexVeth Chat ⬜
## Milestone 4: PexVeth API ⬜
## Milestone 5: Studio core ⬜
## Milestone 6: Agent ecosystem ⬜
## Milestone 7: Shared ecosystem ⬜
## Milestone 8: Stabilization & Windows beta ⬜

Scope for M3–M8 is as defined in `PRODUCT_REQUIREMENTS.md` §Milestones.
Chat (M3) and API (M4) come before Studio (M5) on purpose, so the product
does not drift into being IDE-only.
