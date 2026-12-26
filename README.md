# PexVeth

**Intelligence, engineered to work.** An intelligent engineering ecosystem for Windows.

PexVeth is three equal products in one desktop application, built on shared infrastructure:

| Product | What it is |
|---|---|
| **Chat** | Multi-model chat with saved, searchable conversations, documents, pictures, voice and honest free/local/paid labels |
| **Studio** | Project editor: file explorer, CodeMirror editor, search, Git, terminal, code intelligence, inline completion, and assistants that propose edits you review |
| **API** | OpenAI-compatible gateway on your PC: API keys, model allow-lists, usage, and a lab that tests models on your own prompts |

> **Status:** all workspaces work, including Agents (with a browser, routines and tools), Workflows and Knowledge
> (with meeting notes). The installer is not code-signed yet. What is limited or untested is listed in
> [`docs/KNOWN_ISSUES.md`](docs/KNOWN_ISSUES.md); see also [`docs/DEVELOPMENT_ROADMAP.md`](docs/DEVELOPMENT_ROADMAP.md).

## Using PexVeth

1. Run the installer (`PexVeth_<version>_x64-setup.exe`). It is not code-signed yet, so Windows SmartScreen may
   say "Windows protected your PC": choose **More info → Run anyway** (KI-012).
2. Start PexVeth. It starts its own local engine; nothing else needs installing. Your data stays in
   `%APPDATA%\com.pexveth.desktop`.
3. Create a local account (title bar → **Sign in → Create account**).
4. Add at least one model source in **Settings → Providers**:
   - a free key from Groq, OpenRouter, NVIDIA or Cloudflare (stored in Windows Credential Manager, never shown again), or
   - run [Ollama](https://ollama.com) or LM Studio on this PC; PexVeth finds them automatically.
5. **Chat**: pick a model (paid ones stay off unless you allow them) and start typing.
   **Studio**: open a project folder; allow commands for it to use the terminal and Git.
   **API**: create a key and point any OpenAI SDK at `http://127.0.0.1:7410/openai/v1`.

Optional programs PexVeth uses when you have them (it never downloads any): language servers for Studio
(**Code** in the bottom bar says which), a Whisper server for speech that stays on this PC, a Stable Diffusion WebUI
for pictures, and Edge or Chrome for agents that browse.

Updating: run the newer installer over the old one; your data is kept.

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
pnpm dev:desktop     # Tauri desktop window (needs Rust + MSVC); uses the dev backend above
pnpm dev:web         # UI only, in a browser (native features show as unavailable)
```

In development, provider keys come from `backend/.env` (see `.env.example`). In the installed app they come
from Settings → Providers.

## Quality gates

```powershell
pnpm typecheck       # strict TypeScript across all workspaces
pnpm lint            # ESLint, including architecture-boundary rules
pnpm test            # Vitest: unit, component, backend integration (real migrations on PGlite)
pnpm test:rust       # cargo test: local runtime (SQLite, credentials, workspace guard, runner, engine)
pnpm test:e2e        # Playwright: the real page against the real engine
pnpm build           # production builds
pnpm build:runtime   # bundle the local engine (backend + Node.js + PGlite) into src-tauri/runtime
node scripts/smoke-runtime.mjs   # start the bundled engine on a spare port and check it
pnpm build:desktop   # engine bundle + Windows NSIS installer
```

Gates run sequentially (`--workspace-concurrency=1`) so they fit on 8 GB machines.

## Principles

No placeholder buttons. No fabricated responses or analytics. No provider secrets in the frontend.
Every fallback is visible. A screen that looks finished is not evidence that a feature works.
