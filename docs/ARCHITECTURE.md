# PexVeth Architecture

> Status: Milestone 0 (foundation). This document is the source of truth for
> module boundaries. Change it in the same commit as any boundary change, and
> record the reason in `DECISIONS.md`.

## 1. Three products, one platform

PexVeth ships three peer products inside one Windows desktop application:

| Product | Purpose | Primary workspace |
|---|---|---|
| **Chat** | Multi-model AI chat, research, file analysis | `frontend/desktop/src/features/chat` |
| **Studio** | Agentic IDE: editor, terminal, Git, coding agents | `frontend/desktop/src/features/studio` |
| **API** | Unified AI gateway, API keys, usage, playground | `frontend/desktop/src/features/api-hub` + `backend/gateway` |

They share infrastructure (accounts, projects, model router, provider
registry, memory, task engine) but each has its own workspace layout and its
own feature module. No product imports another product's feature module;
cross-product flows (e.g. Chat → Studio handoff) go through shared services
and typed contracts.

## 2. Three execution environments

```
┌──────────────────────────── Windows machine ────────────────────────────┐
│                                                                          │
│  ┌─────────────── WebView2 ───────────────┐   ┌──── Local runtime ────┐  │
│  │ frontend/desktop/src  (React + TS)     │   │ src-tauri (Rust)      │  │
│  │  • presentation, client state          │◄─►│  • window / OS        │  │
│  │  • no secrets, no direct FS/shell      │IPC│  • local SQLite       │  │
│  └───────────────┬────────────────────────┘   │  • FS, terminal, Git  │  │
│                  │ HTTPS / SSE                │  • external agents    │  │
│                  ▼                            └───────────────────────┘  │
└──────────────────┼───────────────────────────────────────────────────────┘
                   ▼
        ┌──────── backend/ (Node + TS, Fastify) ────────┐
        │ auth • provider registry • AI router          │
        │ API gateway • usage metering • sync           │
        │ provider secrets live ONLY here               │
        └───────────────┬───────────────────────────────┘
                        ▼
           PostgreSQL • object storage • AI providers
```

1. **Frontend** (`frontend/`): React UI only. Talks to the local runtime via
   Tauri IPC commands that are allow-listed by capability files, and talks to
   the backend over HTTP. It never holds provider secret keys.
2. **Local runtime** (`frontend/desktop/src-tauri/`): Rust. It owns anything
   that touches the user's machine: the local SQLite database, filesystem
   access with path validation, terminal processes, Git, and the supervision
   of external coding agents (Claude Code CLI, Antigravity CLI). Every
   operation goes through an explicit command with permission checks.
3. **Backend** (`backend/`): Node.js + TypeScript. Business logic, provider
   adapters, routing/fallback, the public `/v1` gateway, API keys, usage
   accounting, auth and (later) synchronization.

**Local AI providers (Ollama, LM Studio).** These run on the user's machine
and are reached over localhost HTTP. They are still adapters in the backend's
provider registry. When the backend runs locally they work directly. When the
backend is in the cloud it cannot reach the user's localhost, so local
providers will be proxied through the local runtime. That design is scheduled
for Milestone 2 and tracked in `DECISIONS.md` (D-008).

## 3. Repository layout

```
frontend/desktop        Tauri 2 app: React UI (src/) + Rust runtime (src-tauri/)
frontend/design-system  Tokens (CSS variables), fonts, base styles
frontend/shared-ui      Reusable React components built on the tokens
frontend/assets         Brand assets (logo, icon source)
backend/                Fastify modular monolith (see §4)
packages/shared-types   Platform-neutral TS types (ids, Result, enums)
packages/shared-schemas Zod schemas shared by FE and BE (runtime validation)
packages/shared-utils   Pure utilities (backoff, redaction, ids)
packages/provider-contracts  The provider adapter contract + error taxonomy
packages/api-contracts  HTTP contract: paths, request/response schemas
infrastructure/         Deployment descriptors (Cloudflare, monitoring)
docs/                   This documentation set
```

### Package dependency rules

```
shared-types  ◄── shared-schemas ◄── api-contracts
     ▲                  ▲                  ▲
     │                  │                  │
shared-utils     provider-contracts        │
     ▲                  ▲                  │
     └──── backend ─────┴──────────────────┤
     └──── frontend/desktop ───────────────┘  (never imports provider-contracts internals or backend)
```

- `packages/*` must not import from `frontend/*` or `backend/*`, and must not
  use Node-only or DOM-only APIs (they will be reused by Android/web clients).
- `frontend/*` must never import from `backend/*`. Shared shapes go through
  `api-contracts`.
- Provider adapters live in `backend/providers/` and nowhere else.

Internal packages export TypeScript source directly (`"exports": "./src/index.ts"`).
Vite, Vitest and tsx compile them in place, and the backend's production bundle
(tsup) inlines them. This avoids a separate build step per package (D-004).

## 4. Backend modules

The backend is a **modular monolith**: one deployable process with internal
module boundaries. No microservices, queues or Redis until a measured
workload needs them.

| Directory | Responsibility | Milestone |
|---|---|---|
| `core/` | Config (Zod-validated env), error types, logging | 0 |
| `api/` | HTTP routes for the desktop app (`/health`, `/app/*`) | 0+ |
| `database/` | Drizzle schema, client factory, migration runner | 0 |
| `migrations/` | Generated SQL migrations (never edited after release) | 0+ |
| `auth/` | Accounts, sessions, devices, dev-auth mode | 1 |
| `providers/` | One adapter per provider implementing `ProviderAdapter` | 2 |
| `services/provider-registry` | Adapter registration, health, model catalog | 2 |
| `services/ai-router` | Capability-aware routing, fallback, circuit breakers | 2 |
| `services/chat` | Conversations, messages, attachments | 3 |
| `services/research` | Search + retrieval with citations | 3 |
| `gateway/` | Public `/v1/*` OpenAI-compatible API | 4 |
| `services/api-key-management` | Key issuance, hashing, revocation | 4 |
| `services/usage-metering` | Usage records, quotas, rate limits | 4 |
| `services/project-management`, `memory`, `task-engine` | Shared ecosystem | 5–7 |
| `services/agent-orchestrator` | Agent sessions metadata, events | 6 |
| `services/integrations`, `extensions`, `synchronization` | | 6–7 |
| `security/` | Rate limiting, key digests, audit log writer | 1+ |
| `workers/` | Background jobs (in-process at first) | as needed |

Each service exposes a small TypeScript interface. Routes depend on services,
services depend on repositories (database). No route touches Drizzle directly.

## 5. Data ownership

| Data | Owner | Store |
|---|---|---|
| Account, sessions, devices, API keys (hashes), usage, virtual models | Backend | PostgreSQL |
| Provider secrets (platform-level) | Backend | Env / secret manager |
| User-supplied provider keys (BYOK) | Local runtime | Windows Credential Manager |
| UI preferences, window layout | Frontend | localStorage (non-critical) |
| Local settings, recent workspaces, local conversation cache, agent logs | Local runtime | SQLite in `%APPDATA%\com.pexveth.desktop` |
| Project source files | User's disk | Never uploaded without explicit consent |

Synchronization rules are specified in `DATABASE_SCHEMA.md` §Sync. Secrets
are never synchronized as ordinary data.

## 6. Development topology

- `pnpm dev:backend` starts Fastify on `127.0.0.1:7410` with an embedded
  PostgreSQL (PGlite) database in `backend/.data/`. You do not need a
  Postgres server for development or tests.
- `pnpm dev:desktop` starts Vite on `:1420` and the Tauri shell.
- `pnpm dev:web` starts only the Vite UI in a browser. Native features show
  as unavailable, which is useful on machines without Rust.

## 7. Cross-platform readiness

Windows-specific code is confined to `src-tauri/`. Shared packages and the
backend contain no Windows assumptions (paths go through the runtime, line
endings are normalised at the runtime boundary). A future Android or web
client re-implements only the shell and local runtime and reuses
`packages/*` and the backend unchanged.
