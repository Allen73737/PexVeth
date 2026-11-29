# PexVeth

**Intelligence, engineered to work.** An intelligent engineering ecosystem for Windows.

PexVeth is three equal products in one desktop application, built on shared infrastructure:

| Product | What it is |
|---|---|
| **Chat** | Multi-model AI workspace: research, documents, vision, Model Arena |
| **Studio** | Agentic IDE: Monaco editor, terminal, Git, native agent, Claude Code CLI and Antigravity CLI |
| **API** | Unified AI gateway: OpenAI-compatible `/v1`, API keys, virtual models, usage metering |

> **Status:** Milestone 0, the foundation. The shell, design system, backend, local database and contracts
> are built and tested. The products themselves arrive in milestones 2–7. See
> [`docs/DEVELOPMENT_ROADMAP.md`](docs/DEVELOPMENT_ROADMAP.md) and [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md).

## Repository

```
frontend/desktop        Tauri 2 app: React UI (src/) + Rust local runtime (src-tauri/)
frontend/design-system  Design tokens, fonts, base styles
frontend/shared-ui      Reusable React components
backend/                Fastify modular monolith (auth, router, gateway, metering)
packages/*              Platform-neutral types, schemas, utils and contracts
docs/                   Architecture, decisions, schema, security, testing
```

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first.

## Prerequisites (Windows)

| Tool | Version | Notes |
|---|---|---|
| Node.js | ≥ 22.12 LTS | |
| pnpm | 10.x | `npm i -g pnpm` |
| Rust | stable (MSVC) | `winget install Rustlang.Rustup` |
| MSVC C++ Build Tools | VS 2022 | `winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` (needs admin / UAC) |
| WebView2 | evergreen | Preinstalled on Windows 11 |

No PostgreSQL install is needed for development. The backend uses embedded PGlite (DECISIONS D-003).

## Getting started

```powershell
pnpm install
pnpm dev:backend     # Fastify on http://127.0.0.1:7410 (embedded Postgres in backend/.data)
pnpm dev:desktop     # Tauri desktop window (needs Rust + MSVC)
pnpm dev:web         # UI only, in a browser (native features show as unavailable)
```

## Quality gates

```powershell
pnpm typecheck       # strict TypeScript across all workspaces
pnpm lint            # ESLint, including architecture-boundary rules
pnpm test            # Vitest: unit, component, backend integration (real migrations on PGlite)
pnpm test:rust       # cargo test: local SQLite runtime
pnpm build           # production builds
pnpm build:desktop   # Windows NSIS installer
```

Gates run sequentially (`--workspace-concurrency=1`) so they fit on 8 GB machines.

## Principles

No placeholder buttons. No fabricated responses or analytics. No provider secrets in the frontend.
Every fallback is visible. A screen that looks finished is not evidence that a feature works.
