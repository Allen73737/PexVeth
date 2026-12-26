# Database Schema

Two databases with distinct owners (see ARCHITECTURE §5):

- **Cloud**: PostgreSQL (PGlite in dev/test). Owned by `backend/`. Drizzle
  schema in `backend/database/schema/`, SQL in `backend/migrations/`.
- **Local**: SQLite. Owned by the Rust runtime. Migrations embedded in
  `frontend/desktop/src-tauri/src/local_db.rs`.

Status legend: **[M0]** implemented now; **[Mn]** designed, implemented in milestone n.

## Conventions

- Primary keys: `text` ids with a type prefix + 26-char ULID-style body
  (`usr_01J…`). They sort by time, are safe in URLs, and the prefix tells you
  the type in logs.
- Every user-owned row has `owner_id → users.id ON DELETE CASCADE`, and every
  query filters by it. Repositories take `ownerId` as a required argument.
- Timestamps: `timestamptz`, UTC, `created_at` default `now()`. Mutable rows
  also get `updated_at`.
- Soft delete (`archived_at`) only where the product needs archive. Real
  delete everywhere else.
- Sync-eligible rows carry `version bigint` (monotonic per row) and
  `deleted_at` tombstones (see §Sync).
- Secrets are never stored in plaintext. API keys are stored as an HMAC-SHA256
  digest with a server-side pepper, plus a display prefix.

## Cloud schema

### Identity [M0 tables, M1 behaviour]
| Table | Key columns | Notes / indexes |
|---|---|---|
| `users` | id, email (citext-like lower unique), display_name, password_hash null, email_verified_at, created_at, updated_at | `UNIQUE(lower(email))` |
| `sessions` | id, user_id, device_id null, refresh_token_digest, expires_at, revoked_at, created_at, last_seen_at | idx(user_id), `UNIQUE(refresh_token_digest)` |
| `devices` | id, user_id, name, platform (`windows`/`android`/`web`), app_version, last_seen_at, created_at | idx(user_id) |
| `audit_events` | id, user_id null, actor (`user`/`system`/`agent`), action, target_type, target_id, metadata jsonb (redacted), ip, created_at | idx(user_id, created_at desc) |

### AI infrastructure [M2]
| Table | Key columns | Notes |
|---|---|---|
| `provider_configs` | id, owner_id null (null = platform), provider (`groq`,`openrouter`,`nvidia`,`cloudflare`,`ollama`,`lmstudio`,`openai_compatible`), label, base_url, secret_ref (pointer, never the secret), enabled, created_at | idx(owner_id) |
| `models` | id, provider, provider_model_id, display_name, capabilities text[], context_window, max_output_tokens, pricing jsonb null, free_tier bool, status, refreshed_at | `UNIQUE(provider, provider_model_id)` |
| `routing_policies` | id, owner_id, name, task_category, strategy jsonb, allow_paid bool default false, created_at | idx(owner_id) |
| `provider_health` | provider, model_id null, state (`closed`/`open`/`half_open`), failures, cooldown_until, checked_at | PK(provider, model_id) |

### Chat [M3]
| Table | Key columns | Notes |
|---|---|---|
| `folders` | id, owner_id, name, position | |
| `conversations` | id, owner_id, project_id null, folder_id null, title, instructions, pinned, temporary, archived_at, parent_conversation_id null, branch_from_message_id null, version, updated_at | idx(owner_id, updated_at desc), idx(project_id) |
| `messages` | id, conversation_id, parent_message_id null, role, content jsonb (parts), model_id, provider, routed_via jsonb (fallback trail), usage jsonb, status, created_at | idx(conversation_id, created_at) |
| `attachments` | id, owner_id, conversation_id null, kind, mime, size_bytes, sha256, storage_key, extraction_status, created_at | idx(owner_id) |
| `citations` | id, message_id, url, title, snippet, retrieved_at | idx(message_id) |

### API hub [M4]
| Table | Key columns | Notes |
|---|---|---|
| `api_keys` | id, owner_id, name, prefix (first 8 chars, display), digest (HMAC-SHA256, unique), scopes text[], allowed_models text[] null, quota jsonb null, expires_at, revoked_at, last_used_at, created_at | `UNIQUE(digest)`, idx(owner_id) |
| `virtual_models` | id, owner_id, alias, primary_model, fallback_models text[], allowed_providers text[], task_category, preferences jsonb | `UNIQUE(owner_id, alias)` |
| `api_requests` | id (request id), owner_id, api_key_id null, endpoint, requested_model, resolved_model, provider, status_code, error_code, latency_ms, streamed, created_at | idx(owner_id, created_at desc), idx(api_key_id, created_at desc) |
| `usage_records` | id, request_id, owner_id, api_key_id null, provider, model, input_tokens null, output_tokens null, source (`provider_reported`/`estimated`), created_at | idx(owner_id, created_at), idx(api_key_id, created_at) |

`input_tokens`/`output_tokens` are nullable. They are never invented when a
provider omits usage. `source` separates estimated from confirmed counts.

### Projects, memory, tasks, agents [M5–M7]
| Table | Key columns |
|---|---|
| `projects` | id, owner_id, name, description, instructions, archived_at, version, updated_at |
| `memory_items` | id, owner_id, scope (`global`/`project`/`agent_run`/`external_ref`), project_id null, content, source jsonb, enabled, version |
| `tasks` | id, owner_id, project_id null, kind, status, payload jsonb, result jsonb, error, created_at, updated_at |
| `agent_sessions` | id, owner_id, project_id, agent_kind (`native`/`claude_code`/`antigravity`/`custom_cli`), status, started_at, ended_at, exit_code |
| `agent_events` | id, agent_session_id, seq, type, payload jsonb, created_at. `UNIQUE(agent_session_id, seq)` |
| `checkpoints` | id, agent_session_id, label, snapshot_ref, created_at |
| `extensions` | id, owner_id, extension_id, version, enabled, granted_permissions text[], settings jsonb |
| `integrations` | id, owner_id, kind, method (`api`/`oauth`/`mcp`/`git`/`cli`/`custom`), label, config jsonb, secret_ref, status |
| `mcp_servers` | id, owner_id, project_id null, name, transport (`stdio`/`http`), config jsonb, enabled_tools text[], status |
| `notifications` | id, owner_id, kind, title, body, read_at, created_at |
| `connections` | id, owner_id, kind (`email`/`calendar`/`github`), label, config jsonb, secret (sealed) |
| `lab_sets`, `lab_runs` | A test with its cases; one run on several models with every answer and mark (D-046) |
| `meetings` | id, owner_id, title, lines jsonb (`at`, `who`, `text`), notes, conversation_id null (D-052). No sound. |

Agent sessions and MCP stdio servers execute locally. The cloud tables hold
*metadata only*. Logs and file diffs stay in local SQLite unless the user
syncs them.

## Local schema (SQLite) [M0]

| Table | Purpose |
|---|---|
| `schema_migrations(version INTEGER PK, applied_at TEXT)` | Migration bookkeeping |
| `settings(key TEXT PK, value TEXT JSON, updated_at TEXT)` | Local settings KV |
| `recent_workspaces(path TEXT PK, label TEXT, opened_at TEXT)` | [M5] Recent projects |
| `agent_logs`, `terminal_sessions`, `local_conversations_cache` | [M3, M5, M6] |

Migrations are forward-only, run inside a transaction, and the DB file is
copied to `local.db.bak` before any migration that alters existing tables.

## Sync [designed now, implemented post-M8]

- Sync-eligible: conversations, messages, projects (metadata), settings,
  memory items, task status, agent session metadata, API key metadata,
  extension configs.
- **Never synced:** secrets, provider keys, project source files (unless
  explicitly uploaded), local terminal logs.
- Protocol: per-row `version`, client sends `since` cursor; server is
  authoritative; conflicts resolve by last-writer-wins on scalar fields, and
  message lists are append-only, so they merge by union.
