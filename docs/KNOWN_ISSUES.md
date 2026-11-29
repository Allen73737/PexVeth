# Known Issues

Severity: **critical** blocks release · **major** blocks a milestone · **minor** tracked.

| ID | Severity | Issue | Plan |
|---|---|---|---|
| KI-001 | major | MSVC C++ Build Tools install was cancelled twice (installer exit 1602, UAC not approved), so the Rust runtime and desktop window cannot be compiled on the dev machine yet. | User approves the UAC prompt (see README prerequisites). Then run `pnpm test:rust` and `pnpm dev:desktop`. |
| KI-002 | major | Dev machine RAM is very constrained (7.6 GB, < 0.5 GB free under normal load). Parallel `tsc` runs crashed with V8 allocation failures. | All gates run with `--workspace-concurrency=1`. A first Rust build will be slow; `profile.dev` uses line-tables-only debug info. |
| KI-003 | minor | Aeonik (commercial) is not bundled; headings fall back to Onest unless Aeonik is installed locally. | Bundle after a licence is purchased and committed (D-006). |
| KI-004 | minor | Anka/Coder (OFL) is not on npm; code text falls back to Cascadia Mono / Consolas unless installed. | Vendor the OFL font files into `frontend/assets/fonts/` (M1). |
| KI-005 | minor | Custom app commands are callable from any window. Only one window exists today. | Restrict them through a Tauri app manifest when multi-window arrives (M1). |
| KI-006 | minor | Playwright E2E is not set up yet (browser download size vs. free disk). | M1. |
| KI-008 | minor | Backend cold start on PGlite with a fresh data dir took ~80 s under memory pressure (DB ping is 6 ms once up). Dev/test only; production uses PostgreSQL. | Measure again on a quiet machine; consider lazy PGlite init in M1. |
| KI-009 | minor | Zod is in the UI main chunk (via api-contracts), part of the 113 kB gzip. | Evaluate `zod/mini` for client-side schemas in M1. |
| KI-007 | minor | The backend dev server reads only process env, not `.env`. | Add env-file loading in M1. |
