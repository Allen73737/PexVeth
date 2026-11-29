# Architecture Decision Log

Format: ID, date, status, decision, context and consequences. Never delete an
entry. Supersede it with a new one.

---

### D-001 · 2026-11-28 · Accepted: Modular monolith backend on Fastify
Fastify 5 + TypeScript + Zod. One process with internal module boundaries
(see ARCHITECTURE §4). Microservices, Kafka, Kubernetes and Redis are
explicitly out of scope until a measured workload requires them.

### D-002 · 2026-11-28 · Accepted: Tauri 2 desktop shell, Rust local runtime
Tauri over Electron for idle-RAM and bundle size on low-spec machines (the
reference dev machine is an i3-1115G4 with 7.6 GB RAM). WebView2 is the
renderer and is preinstalled on Windows 11.

### D-003 · 2026-11-28 · Accepted: PostgreSQL in production, PGlite in dev/test
The cloud schema targets PostgreSQL. For development and automated tests the
backend uses PGlite, which is PostgreSQL compiled to WASM and running
in-process, through Drizzle's `pglite` driver. This gives real Postgres
semantics (types, constraints, SQL) with no server install, and the test
suite stays hermetic. Production uses `node-postgres` against
`DATABASE_URL`. The same Drizzle schema and SQL migrations are used for both.
*Consequence:* do not use PG extensions that PGlite lacks without adding a
test guard.

### D-004 · 2026-11-28 · Accepted: Internal packages export TS source
`packages/*` and `frontend/design-system|shared-ui` export `./src/index.ts`
directly. Consumers (Vite, Vitest, tsx) compile them, and the backend's
production build bundles them with tsup. There is no per-package build step
or `dist/` drift.
*Consequence:* packages must be valid under the strictest consumer tsconfig.

### D-005 · 2026-11-28 · Accepted: Local desktop data in SQLite via `rusqlite` (Rust)
The local runtime owns the local DB, not the WebView. The frontend reads and
writes through typed Tauri commands. The SQLite library is bundled (no system
dependency).

### D-006 · 2026-11-28 · Accepted: Font strategy under licensing constraints
- **Onest** (SIL OFL 1.1) is bundled via `@fontsource-variable/onest` for UI text.
- **Aeonik** (CoType Foundry, commercial) is **not bundled**. Embedding it in
  a distributed app requires a purchased app/desktop licence. CSS references
  `local("Aeonik")` and falls back to Onest. Bundle it only once a licence
  file is committed under `frontend/assets/fonts/LICENSES/`.
- **Anka/Coder** (SIL OFL 1.1) is not on npm. CSS references
  `local("Anka/Coder")` and falls back to Cascadia Mono, then Consolas (both
  ship with Windows). Vendoring the OFL files into `frontend/assets/fonts/`
  is tracked in KNOWN_ISSUES.
- JetBrains Mono is excluded by product requirement.

### D-007 · 2026-11-28 · Accepted: Minimal client routing via Zustand
The desktop app has 8 top-level workspaces and no URL bar. Navigation state
lives in a persisted Zustand store instead of a router library. If deep
linking becomes a requirement we will revisit this.

### D-008 · 2026-11-28 · Proposed: Local providers through the local runtime
Ollama and LM Studio listen on the user's localhost. A cloud backend cannot
reach them. The proposal is that local-provider adapters share the
`ProviderAdapter` contract and can be hosted either by a locally running
backend or by a thin proxy in the Rust runtime. This will be decided in
Milestone 2.

### D-009 · 2026-11-28 · Accepted: Mock providers only in tests
Mock adapters live in `backend/tests/fixtures/`. They are not exported from
any package entry point and cannot be registered by production config.

### D-010 · 2026-11-28 · Accepted: Icons via `lucide-react`
Tree-shaken ISC-licensed icon set with consistent 1.5px stroke geometry. One
icon set across all three products.
