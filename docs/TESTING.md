# Testing

## Layers

| Layer | Tool | Location | Runs in CI |
|---|---|---|---|
| Unit (pure logic) | Vitest | `packages/*/src/**/*.test.ts` | yes |
| Backend integration (Fastify `inject` + PGlite) | Vitest | `backend/tests/` | yes |
| Provider contract tests (every adapter against recorded fixtures) | Vitest | `backend/tests/providers/` | M2 |
| UI components | Vitest + Testing Library + jsdom | `frontend/**/src/**/*.test.tsx` | yes |
| Native runtime | `cargo test` | `frontend/desktop/src-tauri` | yes |
| End-to-end (UI) | Playwright, real page and engine | `tests/e2e/` | yes |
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
pnpm test:e2e      # Playwright (add `--trace on` to see a failure)
pnpm build         # production builds
```

Some tests need a program and are skipped, or use another one, by environment variable:
- `BROWSER_PATH`: the Chromium for the browser tests.
- `LSP_BIN`: a folder with `typescript-language-server` and `pyright-langserver`, to test code intelligence with real servers.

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

### Milestones 1–6 (2026-12-01)

| Gate | Result |
|---|---|
| `pnpm typecheck` (all workspaces, strict) | ✅ 0 errors |
| `pnpm lint` | ✅ 0 problems (generated engine bundle in `src-tauri/runtime/` excluded) |
| backend (Vitest, real migrations on PGlite, fake provider server) | ✅ 79 / 79 |
| desktop UI (Vitest + Testing Library) | ✅ 46 / 46 |
| design-system 8, shared-ui 10, shared-utils 12, provider-contracts 12 | ✅ 42 / 42 |
| `pnpm test:rust` (credentials, engine, workspace guard, runner, local DB, commands) | ✅ 23 / 23 |
| `node scripts/smoke-runtime.mjs` (packaged engine: health, sign-up, providers, CORS) | ✅ 4 / 4 checks |
| `pnpm build:desktop` | ✅ `PexVeth_0.1.0_x64-setup.exe`, 28.7 MiB |
| Release app launch | ✅ engine started by the app (child process), `/health` ok after ~12 s; closing the window stopped the engine and freed port 7410 |

Not covered by automated tests: the native folder picker and trust dialog,
Credential Manager writes from the UI, and the installer itself (installed
manually). Real provider calls are never made by tests (D-009).

Tests that caught real defects this round: folders sorted after files in
Studio; a leading `/` silently reinterpreted as a workspace path; diffs
listing additions before deletions; quick open ranking folder matches above
file-name matches.

### Milestone 7 and UI pass (2026-12-03)

| Gate | Result |
|---|---|
| `pnpm typecheck` | ✅ 0 errors |
| `pnpm lint` | ✅ 0 problems |
| backend | ✅ 86 / 86 (projects 4, skills 3 new) |
| desktop UI | ✅ 48 / 48 (export 2 new) |
| `pnpm test:rust` | ✅ 23 / 23 |
| `node scripts/smoke-runtime.mjs` | ✅ 8 / 8, including clean shutdown on stdin close and data surviving a restart |
| Visual check | Headless Edge at 1920×1080 of Chat, Projects, API, Extensions (library and run dialog), Integrations, Settings |

Defects found and fixed in this round: the engine was stopped with a hard kill (risk of database
damage; D-014); loading spinners were invisible (inline element); dialog overlays only dimmed the
centre of pages; dialog forms used half the dialog width; status pills were title-cased.

### Tool calling, edit and resend, updates (2026-12-04)

| Gate | Result |
|---|---|
| backend | ✅ 91 / 91 (gateway tool calling 4, edit and resend 1 new) |
| desktop UI | ✅ 52 / 52 (versions, update check, edit visibility 4 new) |
| `pnpm test:rust` | ✅ 24 / 24 (release-URL allow-list new) |
| lint, typecheck | ✅ clean |
| Visual check | Settings → Updates after a real check against GitHub (no releases published yet: reported as such) |
