# Changelog

All notable changes are recorded here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: SemVer, pre-1.0 while in milestones.

## [Unreleased]: Milestone 0

### Added
- Monorepo with separated `frontend/`, `backend/`, `packages/`, `infrastructure/`, `docs/` (pnpm workspaces).
- Documentation set: architecture, product requirements, database schema, API, security, design system,
  roadmap, testing, decisions (D-001 to D-010), known issues.
- Shared packages: `shared-types` (branded ids, Result), `shared-utils` (full-jitter backoff, Retry-After
  parsing, secret redaction, sortable prefixed ids), `shared-schemas` (Zod domain schemas),
  `api-contracts` (error envelope, health contract), `provider-contracts` (adapter interface,
  failure taxonomy with retry/fallback policy).
- Backend: Fastify 5, Zod-validated config, request ids with header validation, unified error envelope,
  body limits, CORS allow-list, log redaction, `GET /health` with a live DB check, Drizzle schema +
  first migration (users, sessions, devices, audit_events), PGlite (dev/test) and node-postgres (prod).
- Design system: dark and light token sets (WCAG contrast verified in tests), Onest bundled, Aeonik and
  Anka/Coder used only when locally installed (licensing).
- Shared UI: Button, IconButton, Kbd, StatusDot, Spinner, EmptyState, Dialog.
- Desktop shell: custom title bar with native window controls, 8-workspace nav rail, command palette
  (Ctrl+K), Ctrl+1–8 navigation, status bar with live backend and runtime status, lazy-loaded
  workspaces, error boundary per workspace, Settings (Appearance, Diagnostics).
- Rust runtime: local SQLite (bundled) with transactional forward-only migrations and a pre-migration
  backup, settings commands with key and size validation, minimal Tauri capabilities, strict CSP.
