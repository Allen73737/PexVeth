# Testing

## Layers

| Layer | Tool | Location | Runs in CI |
|---|---|---|---|
| Unit (pure logic) | Vitest | `packages/*/src/**/*.test.ts` | yes |
| Backend integration (Fastify `inject` + PGlite) | Vitest | `backend/tests/` | yes |
| Provider contract tests (every adapter against recorded fixtures) | Vitest | `backend/tests/providers/` | M2 |
| UI components | Vitest + Testing Library + jsdom | `frontend/**/src/**/*.test.tsx` | yes |
| Native runtime | `cargo test` | `frontend/desktop/src-tauri` | yes |
| End-to-end (UI) | Playwright vs `dev:web` | `tests/e2e/` | M1 |
| Desktop E2E (real WebView2) | tauri-driver + WebdriverIO | `tests/desktop/` | M8 |
| Security | Targeted tests + `pnpm audit` / `cargo audit` | `backend/tests/security/` | M1+ |
| Performance | Startup / idle-RAM measurement script | `scripts/perf/` | M8 |

Rules:
- Tests never call real paid providers. Mock adapters live only in
  `backend/tests/fixtures/` (D-009).
- Each backend integration test gets a fresh in-memory PGlite database with
  real migrations applied, so migrations are exercised on every run.
- A feature is not done when its screen renders. It is done when its
  behaviour, errors and edge cases are covered.

## Commands

```
pnpm typecheck     # tsc --noEmit across all workspaces
pnpm lint          # eslint
pnpm test          # vitest across all workspaces
pnpm test:rust     # cargo test in src-tauri
pnpm build         # production builds
```

## Environment (recorded 2026-11-28)

| Item | Value |
|---|---|
| OS | Windows 11 Home 10.0.26300 |
| CPU / RAM | i3-1115G4 (2C/4T), 7.6 GB |
| Disk free (C:) | ~21 GB before toolchain install |
| Node / pnpm / Git | 22.16.0 / 10.34.9 / 2.50.0 |
| WebView2 | 158.0.4370.45 |
| Rust / MSVC | installed during M0 via winget (see milestone report) |

## Results log

Milestone reports append their actual command output summaries here.

### Milestone 0 (2026-11-29)

| Gate | Result |
|---|---|
| `pnpm typecheck` (9 workspaces, strict) | ✅ 0 errors |
| `pnpm lint` (incl. architecture-boundary rules) | ✅ 0 problems |
| `pnpm test` | ✅ 62 / 62: shared-utils 12, provider-contracts 12, design-system 4, shared-ui 6, backend 18, desktop 10 |
| `pnpm build` | ✅ UI main chunk 369.5 kB (113.5 kB gzip), workspaces 0.35–3.9 kB each; backend `dist/server.js` 14.1 kB |
| Live smoke (`node dist/server.js` + HTTP) | ✅ `/health` 200 with DB ping 5.9 ms; request id echo; CORS Tauri origin allowed; 404 envelope |
| `pnpm test:rust` | ⛔ not run: MSVC Build Tools missing (KI-001) |
| `pnpm dev:desktop` | ⛔ not run: same |

Notes: on this machine tests must run with one worker (`--pool=threads --maxWorkers=1
--no-file-parallelism`, now the default in every package). Two initial failures were
harness issues, not product defects: missing Testing Library cleanup in shared-ui, and
a 1 s async timeout that was too short for lazy-chunk transforms.
