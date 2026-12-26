# API Documentation

Contracts are defined in code in `packages/api-contracts` (Zod schemas), and
this document must agree with them.

Base URL (dev): `http://127.0.0.1:7410`

## Conventions

- JSON bodies, UTF-8. Max request body 1 MiB (raised for upload routes later).
- Every response carries an `x-request-id` header. A client-supplied
  `x-request-id` is accepted if it matches `^[A-Za-z0-9_-]{8,64}$`;
  otherwise the server generates one.
- Errors use one envelope:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Human-readable, safe to show",
    "requestId": "req_01J...",
    "details": {}
  }
}
```

### Error codes

| HTTP | `code` | Retry? |
|---|---|---|
| 400 | `validation_failed` | no |
| 401 | `unauthenticated` | no |
| 403 | `forbidden` | no |
| 404 | `not_found` | no |
| 409 | `conflict` | no |
| 413 | `payload_too_large` | no |
| 429 | `rate_limited` | yes, after `retry-after` |
| 500 | `internal_error` | maybe |
| 502 | `upstream_error` | yes |
| 503 | `unavailable` | yes |
| 504 | `upstream_timeout` | yes |

## Implemented endpoints (M0)

### `GET /health`
Liveness and readiness. It does not require auth and never returns secrets.

```json
{
  "status": "ok",
  "service": "pexveth-backend",
  "version": "0.1.0",
  "uptimeSeconds": 12.3,
  "database": { "status": "ok", "driver": "pglite", "latencyMs": 1.2 }
}
```

`status` is `"degraded"` (HTTP 503) when the database check fails.

## Authentication (M1)

Accounts are optional; local features work signed out. All bodies are JSON and
validated against `packages/api-contracts`. Authenticated routes need
`Authorization: Bearer <accessToken>`.

| Method & path | Auth | Body | Success |
|---|---|---|---|
| `POST /v1/auth/register` | no | `{ email, password (10–256), displayName?, device }` | 201 `AuthResponse` |
| `POST /v1/auth/login` | no | `{ email, password, device }` | 200 `AuthResponse` |
| `POST /v1/auth/refresh` | no | `{ refreshToken }` | 200 `AuthResponse` (new refresh token) |
| `POST /v1/auth/logout` | yes | none | 204 |
| `GET /v1/auth/me` | yes | none | 200 `{ user }` |
| `GET /v1/auth/sessions` | yes | none | 200 `{ sessions: SessionSummary[] }` |
| `DELETE /v1/auth/sessions/:sessionId` | yes | none | 204, or 404 if not yours |

`device` is `{ name, platform: "windows" | "android" | "web", appVersion? }`.
`AuthResponse` is `{ user, tokens: { accessToken, accessTokenExpiresAt,
refreshToken, refreshTokenExpiresAt, sessionId } }`.

Behaviour clients must handle:
- Wrong password and unknown email both return 401 `unauthenticated` with the
  same message.
- After `AUTH_MAX_ATTEMPTS` failures per email+IP: 429 `rate_limited`,
  `details.retryAfterSeconds`.
- Refresh tokens are single-use. Presenting an already-rotated token revokes
  the session (401). Clients must serialise refreshes.
- Revoking a session takes effect on the next request (the access token is
  checked against the session row).

## Providers and models (M2)

Both require sign-in. Provider keys are read from the backend environment only
(`GROQ_API_KEY`, `OPENROUTER_API_KEY`, `NVIDIA_API_KEY`,
`CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`, `OPENAI_COMPATIBLE_*`) and
are never returned. Ollama and LM Studio are probed on this machine when
`LOCAL_PROVIDERS=true`.

| Method & path | Returns |
|---|---|
| `GET /v1/providers[?refresh=true]` | `{ providers: [{ id, displayName, locality, status, message, latencyMs, modelCount, circuit }] }` |
| `GET /v1/models` | `{ models: [{ ref, provider, providerName, locality, providerModelId, displayName, capabilities, contextWindow, freeTier, pricing }] }` |

A provider whose catalog cannot be fetched is reported as `unavailable` with
`modelCount: 0`. No model list is ever invented. `freeTier` is true only for
local models, Groq's free plan, and OpenRouter models priced at 0.
`pricing` is null when unknown, and unknown does not mean free.

## Streaming chat (M2/M3)

`POST /v1/chat/stream` (stateless) and
`POST /v1/conversations/:id/reply` (stored) both answer with
`text/event-stream`. Each event is `data: <JSON>`:

| `type` | Fields | Meaning |
|---|---|---|
| `saved` | `userMessageId`, `assistantMessageId` | Conversation replies only; sent first |
| `route` | `model`, `provider`, `displayName`, `attempt`, `reason` (`selected`/`fallback`) | A model was chosen. Every fallback is announced |
| `retry` | `model`, `attempt`, `delayMs`, `error` | Transient failure; retrying the same model |
| `delta` | `text` | Next piece of the answer |
| `done` | `finishReason`, `usage` (nullable counts), `latencyMs` | Finished |
| `error` | `code`, `message`, `retryable` | Failed; the message is safe to show |

Routing rules:
- `model` is `"auto"` or a ref from `/v1/models`. An explicit ref is used even if paid.
- Fallback (default on) only moves to other models before any text was sent,
  and only to free or local models unless `allowPaid: true`.
- Permanent errors (bad key, invalid request, content filtered) never fall back.
- Each provider has a circuit breaker (3 transient failures leads to a 60 s cooldown;
  an exhausted quota leads to 5 min).
- Closing the connection cancels the provider request.

## Conversations (M3)

All require sign-in. Another user's conversation returns 404.

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/conversations` | none | `{ conversations }`, pinned first, then most recent |
| `GET /v1/conversations?q=text` | none | Up to 50 matches on title or any message (case-insensitive, `%` and `_` literal, ≤ 200 chars), newest first, each with a `snippet` around the first matching message |
| `POST /v1/conversations` | `{ title?, modelRef? }` | 201 `{ conversation }` |
| `GET /v1/conversations/:id` | none | `{ conversation, messages }` |
| `PATCH /v1/conversations/:id` | `{ title?, pinned?, instructions?, modelRef?, folder? }`; `folder: null` takes it out | `{ conversation }` |
| `POST /v1/conversations/folders` | `{ from, to }` renames a folder (an existing name merges them); `to: null` removes it and keeps the chats | 204 |
| `DELETE /v1/conversations/:id` | none | 204 (messages are deleted with it) |
| `POST /v1/conversations/:id/reply` | `{ content, model, allowPaid?, allowFallback?, temperature?, regenerateFrom? \| editFrom?, research? }`; `research` adds `research` and `citations` events and stores `citations` on the answer | SSE stream (above). `editFrom` replaces that user message and everything after it with `content`. |

The assistant message is saved before the stream closes, including partial
(`cancelled`) and failed (`error`, with `errorCode`) answers, so the stored
history matches what the user saw. The first message titles a "New chat".

## Images and branching (M8)

- **Images:** `POST /v1/conversations/:id/reply` accepts `images` (up to 4 base64 `data:image/png|jpeg|webp|gif`
  URLs, about 5 MB each; the reply endpoint allows 32 MB bodies). They are stored on the user message
  (`images`) and sent to the model as image parts. While a conversation contains images, replies need a
  vision model: an explicit model without vision gets 400 before anything is stored; `auto` considers
  only vision models.
- **Branching:** `POST /v1/conversations/:id/branch` with `{ fromMessageId }` creates a new conversation
  (same project and instructions, title "… (branch)") holding a copy of the messages up to and including
  that message, plus the results of any copied tool calls. The original is unchanged.

## Model comparison (M8)

`POST /v1/chat/compare` with `{ prompt, models: [2–4 explicit provider:model refs], instructions?, temperature? }`
streams every model's answer in one SSE response: `{ type: "lane", lane, event }` (the usual chat
events per column), then `{ type: "compare_done" }`. Choosing a model is consent to use it, so paid
models are allowed; there is no fallback, so each column is exactly the model chosen. `auto` and
duplicates are rejected. Nothing is stored. To keep an answer, create a conversation with
`seed: { user, assistant, modelRef }` (POST /v1/conversations).

## Agent tools in Chat (M8)

`POST /v1/conversations/:id/reply` with `tools: true` lets the model use PexVeth's tools. Extra SSE
events: `tool_call` (`id`, `name`, `arguments`, `needsApproval`), `tool_result` (`id`, `ok`,
`content` preview), and `tool_approval` (`messageId`, `calls` with a one-line `summary`), after which
the stream ends with `done` (`finishReason: "tool_approval"`).

| Tool | Approval | What it does |
|---|---|---|
| `search_chats` | no | Searches the user's own conversations |
| `calculate` | no | Exact arithmetic (own parser, no code evaluation) |
| `current_time` | no | Date and time, optional IANA time zone |
| `list_projects` | no | The user's projects and their instructions |
| `fetch_url` | **yes** | Public http(s) page as text; private and local addresses refused (also after redirects); 10 s, 2 MB, 20,000 characters |

To continue a paused reply, send `{ model, toolDecisions: [{ id, approve }] }` covering every waiting
call (400 otherwise; 409 if nothing waits). While a reply waits, new agent-mode messages get 409.
Stored messages carry `toolCalls` (assistant), and `toolCallId` / `toolName` (role `tool`).

## Projects (M7)

Session-authenticated. Another user's project returns 404, and cannot be attached to your chats.

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/projects` | none | `{ projects }` with `conversationCount`, most recently updated first |
| `POST /v1/projects` | `{ name, description?, instructions? (≤ 8,000) }` | 201 `{ project }` |
| `GET /v1/projects/:id` | none | `{ project }` |
| `PATCH /v1/projects/:id` | `{ name?, description?, instructions? }` | `{ project }` |
| `DELETE /v1/projects/:id` | none | 204. Its chats are kept and leave the project. |

Chats: `POST /v1/conversations` accepts `projectId`; `PATCH /v1/conversations/:id` accepts
`projectId` (or `null` to remove); `GET /v1/conversations?projectId=` filters. A project's
instructions are sent as the first system message of every reply in its chats.

### Project files and notes

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/projects/:id/documents` | none | `{ documents }` (kind, name, size, preview) |
| `POST /v1/projects/:id/documents` | `{ kind: "file" \| "note", name, content (≤ 200,000 chars) }` | 201 `{ document }`. At most 50 per project and 2,000,000 characters in total. |
| `DELETE /v1/projects/:id/documents/:documentId` | none | 204 |

In a project chat, every reply adds a reference message built from the project: all notes, plus the
file excerpts that best match the latest user message (BM25 keyword ranking over overlapping
chunks; up to 5 excerpts and 6,000 characters). This is keyword matching, not semantic search. The
stream sends `{ type: "context", sources: [names] }` before the answer.

## Skills (M7)

Session-authenticated, owner-only.

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/skills` | none | `{ skills }`, most used first; each has `variables` parsed from `{{name}}` placeholders |
| `POST /v1/skills` | `{ name, description?, template (≤ 8,000) }` | 201 `{ skill }` |
| `PATCH /v1/skills/:id` | `{ name?, description?, template?, used?: true }` | `{ skill }`. `used` counts a use without changing `updatedAt`. |
| `DELETE /v1/skills/:id` | none | 204 |

## API keys and usage (M4)

Session-authenticated (the desktop app), never with an API key.

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/api-keys` | none | `{ apiKeys }` (prefix, name, limits, last use; never the key) |
| `POST /v1/api-keys` | `{ name, allowedModels?, allowPaid? (false), expiresInDays?, monthlyBudgetUsd? (0.01–100000 or null) }` | 201 `{ key, apiKey }`, `cache-control: no-store`. The key is shown only here. At most 25 active keys. |
| `PATCH /v1/api-keys/:id` | `{ monthlyBudgetUsd: number \| null }` | `{ apiKey }`; `null` removes the budget |
| `DELETE /v1/api-keys/:id` | none | 204, takes effect on the next request |

Key summaries include `monthlyBudgetUsd`, `spentThisMonthUsd` (known cost since the 1st of the
month, UTC) and `unpricedThisMonth` (successful requests whose cost is unknown). Cost is
`input tokens × input price + output tokens × output price`, using the tokens the provider reported
and the model's published price. Free models cost 0. A request with no reported usage, or to a
model without a published price, has unknown cost: it is counted in `unpricedThisMonth` and not
guessed. `/v1/usage` totals add `costUsd` and `requestsWithoutCost` the same way.
| `GET /v1/usage?days=1..90` | none | Totals, per-model breakdown and recent requests. Token counts are provider-reported only; requests without usage are counted in `requestsWithoutUsage`. |

## Personal agents (D-018)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/agents` | none | `{ agents }` |
| `POST /v1/agents` | `{ name, description, instructions, icon, color, modelRef, tools, starters (≤ 4), routine \| null }` | 201 `{ agent }`; 409 above 100 agents |
| `POST /v1/agents/draft` | `{ idea, current?, model, allowPaid? }`; `current` is an agent to change instead | `{ draft }`, not saved; 502 if the model's answer isn't usable |
| `PATCH /v1/agents/:id` | any of the fields above | `{ agent }` |
| `DELETE /v1/agents/:id` | none | 204; its memory goes too, its chats stay |
| `GET /v1/agents/:id/memories` | none | `{ memories }` |
| `DELETE /v1/agents/:id/memories/:memoryId` | none | 204 |
| `GET /v1/agents/:id/notes` | none | `{ notes }` |
| `DELETE /v1/agents/:id/notes/:noteId` | none | 204 |
| `GET /v1/agents/reminders` | none | `{ reminders }`, soonest first |
| `DELETE /v1/agents/reminders/:reminderId` | none | 204. Cancels it, or claims it before showing; a second call gets 404 |

`routine` is `{ prompt, everyHours (1–720), nextAt }`. `tools` holds built-in tool names plus `memory`,
`notebook`, `reminders`, `team`, `wikipedia`, `weather`, `mcp` and `computer`. An agent may take 16 tool steps
per message. Start a chat with `POST /v1/conversations { agentId }`. Replies in that chat use the agent's
model and tools; `model` and `tools` in the reply request are ignored.

### Pictures (D-045)

`GET /v1/pictures/makers` lists what can make pictures now. `POST /v1/conversations/:id/picture { prompt, maker, shape?, source? }`
adds the request and the picture to the chat (201). `source` is a data: URL to change, for makers with `edits`.
If no picture was made, nothing is stored.

### Model test lab (D-046)

`GET/POST /v1/lab/sets`, `PUT/DELETE /v1/lab/sets/:id` keep tests `{ name, instructions?, cases: [{ id, prompt, check: { type, value } }] }`
with `type` one of `contains`, `equals`, `matches`, `json`, `judge`. `POST /v1/lab/sets/:id/runs { models, judge?, tries? }`
answers 202 at once; read `GET /v1/lab/runs/:id` for answers as they arrive, or `POST /v1/lab/runs/:id/stop`. One run at a time.

### Inline completion (D-047)

`POST /v1/code/complete { path, prefix, suffix, context?, model?, allowPaid? }` returns `{ text, model }`: what to insert
at the cursor, or an empty `text` for nothing.

### GitHub (D-048)

Desktop engine only, with a token from `POST /v1/connections { kind: "github", token }`. `GET /v1/github/issues?repo=owner/name`,
`GET /v1/github/issues/:number?repo=…` (with comments), `POST /v1/github/pulls { repo, head, title, body?, draft? }` for a
branch that is already pushed; the base is the repository's default branch.

### Agents' browser (D-049, D-050)

Desktop engine only. `GET /v1/browser` gives its state; `POST /v1/browser { url?, record? }` opens it; `DELETE /v1/browser`
closes it, and `?data=true` also deletes its profile. While recording, `POST /v1/browser/pick` makes the next click
choose text to read, and `POST /v1/browser/recorded` ends it and returns `{ actions }` for a workflow's `browser` step.
`BROWSER_PATH` names another Chromium. A tool call that waits for approval may carry a `summary` in words.

### Computer use (D-019) and voice (D-020)

An agent whose `tools` include `computer` is offered `use_computer` when the reply request has
`computer: true` (the desktop app sends it). Each call pauses the reply (`tool_approval`). The app
carries it out and answers with `toolDecisions: [{ id, approve, output }]`. `output` is accepted only
for `use_computer`. Only the latest two screen readings are sent to the model again.

`GET /v1/voice` returns `{ uses: "local" | "groq" | null }` (D-052). `POST /v1/voice/transcribe { audio: "data:audio/wav;base64,…" }`
returns `{ text }`. 503 with neither a Whisper server nor a Groq key, 502 if the one in use fails, 429 at Groq's limit.

### Meetings (D-052)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/meetings` | none | `{ meetings }`, newest first, without their text |
| `POST /v1/meetings` | `{ title }` | 201 `{ meeting }`; 503 when nothing can turn speech into text |
| `GET`, `PATCH`, `DELETE /v1/meetings/:meetingId` | `{ title?, notes? }` for `PATCH` | `{ meeting }` with `lines` and `notes`; 204 for `DELETE` |
| `POST /v1/meetings/:meetingId/audio` | `{ audio: "data:audio/wav;base64,…", at (ms), who: "me" \| "them" }` | `{ text }`; the sound isn't stored |
| `POST /v1/meetings/:meetingId/notes` | `{ model, allowPaid? }` | `{ meeting }` with new `notes` |
| `POST /v1/meetings/:meetingId/chat` | `{ model }` | `{ meeting }` with the `conversationId` of a chat about it |

## Sync (D-029)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/sync` | none | `{ available, settings }`; never the passphrase |
| `PUT /v1/sync` | `{ folder, passphrase (≥ 10) }` | `{ report }` after a first sync; 400 if the folder doesn't exist |
| `POST /v1/sync/run` | none | `{ report: { devices, added, updated, deleted, unreadable } }` |
| `DELETE /v1/sync` | none | 204; files already written stay |

## Phone access tunnel (D-035)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/tunnel` | none | `{ available, installed, state, url, phoneUrl, webhooks, error }`; `phoneUrl` holds the key after `#`; not cached |
| `POST /v1/tunnel` | `{ webhooks? }` | the status once cloudflared gives an address; 503 if it isn't installed; 403 outside the desktop app |
| `DELETE /v1/tunnel` | none | the status, off |

Through the tunnel only the gateway answers: `GET /companion`, `POST /x` with `{ iv, ct }` (AES-256-GCM of
`{ method, path, auth?, body?, ts, nonce }`, answered with the sealed `{ status, type, body }`), and, if allowed,
`/hooks/:token`.

## Knowledge (D-034)

| Method & path | Body | Success |
|---|---|---|
| `POST /v1/knowledge/search` | `{ query, sources?, limit? }` | `{ hits: [{ id, source, title, snippet, ref, at, match }], problems }`; snippets mark matches with «» |
| `POST /v1/knowledge/answer` | as search, plus `{ model, allowPaid }` | `{ answer, hits, model, problems }`; the answer cites hits as [n] |
| `GET /v1/knowledge/folders` | none | `{ folders, available }` |
| `POST /v1/knowledge/folders` | `{ path, embeddingModel?, cloudConsent? }` | 201 `{ folder }`; 400 for a drive, a Windows folder, or an online model without consent; 403 outside the desktop app |
| `PATCH /v1/knowledge/folders/:id` | `{ embeddingModel, cloudConsent }` | `{ folder }`; a new model re-reads the folder |
| `POST /v1/knowledge/folders/:id/reindex` | none | `{ folder }` |
| `DELETE /v1/knowledge/folders/:id` | none | 204 |

## Workflows (D-032)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/workflows` | none | `{ workflows, available }` |
| `POST /v1/workflows` | `{ name, enabled, graph: { nodes, edges } }` | 201 `{ workflow }`; 400 for a graph with no or two triggers, a loop, or duplicate keys |
| `GET / PUT / DELETE /v1/workflows/:id` | as above | `{ workflow }` / 204. HTTP header values are never returned; send `{ name, keep: true }` to keep one |
| `POST /v1/workflows/:id/run` | `{ input }` | 202 `{ run }`; 429 after 30 starts in a minute |
| `POST /v1/workflows/:id/hook[?renew=1]` | none | `{ url }` of the secret webhook address |
| `GET /v1/workflows/:id/runs` | none | `{ runs }`, newest first, up to 50 |
| `GET /v1/workflow-runs/:runId` | none | `{ run }` with every step's status and result |
| `POST /v1/workflow-runs/:runId/decide` | `{ approve }` | `{ run }`; 409 if it isn't waiting |
| `POST /v1/workflow-runs/:runId/cancel` | none | `{ run }` |
| `POST or GET /hooks/:token` | any JSON (256 KB) | 202 `{ runId }`; 404 unknown, 409 turned off. No sign-in: the token is the key |

## Local models (D-031)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/local-models` | none | `{ available, running, version, hardware, installed, suggested, pulls }` |
| `POST /v1/local-models/pull` | `{ name }` | 202; progress in `pulls`; 503 if Ollama isn't running; 403 outside the desktop app |
| `POST /v1/local-models/pull/cancel` | `{ name }` | `{ ok }` |
| `POST /v1/local-models/remove` | `{ name }` | `{ ok }`; 404 if not installed |
| `POST /v1/local-models/benchmark` | `{ name }` | `{ tokensPerSecond, promptTokensPerSecond, loadSeconds, totalSeconds, onGpu }` from Ollama's timings |

## Storage (D-030)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/storage` | none | `{ available, usage: [{ category, items, bytes }], diskBytes, logBytes, oldestActivity }`; sizes are for the signed-in account, `diskBytes` is the whole folder (null on a server) |
| `POST /v1/storage/compact` | none | `{ beforeBytes, afterBytes }` of the data files without the working log; 403 outside the desktop app, 409 while already compacting |
| `POST /v1/storage/audit/clear` | `{ olderThanDays (30–3650) }` | `{ removed }`; only the caller's entries; 403 outside the desktop app |

## Email and calendar (D-026)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/connections` | none | `{ connections, available }`; never a password or secret address |
| `POST /v1/connections` | `{ kind: "email", name, email, password, imapHost, imapPort?, smtpHost, smtpPort? }` or `{ kind: "calendar", name, url }` | 201 `{ connection }` after a successful check; 502 with the reason otherwise; 403 on a shared server |
| `DELETE /v1/connections/:id` | none | 204 |

## MCP servers (D-017)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/mcp-servers` | none | `{ servers, available }`. `available` is false when this engine can't run MCP servers |
| `POST /v1/mcp-servers` | `{ name (a-z0-9-, ≤ 24), transport?: "stdio" \| "http", command (program or address), args?: string[] (≤ 32), secrets?: { NAME: value } }`; only `secretNames` are ever returned | 201 `{ server }`; 403 if not available; 409 on a duplicate name or more than 10 servers |
| `PATCH /v1/mcp-servers/:id` | `{ command?, args?, enabled? }` | `{ server }` (a running server is stopped) |
| `DELETE /v1/mcp-servers/:id` | none | 204 (the server is stopped) |
| `POST /v1/mcp-servers/:id/test` | none | `{ ok, serverName?, tools: [{ name, description }], error? }`. This starts the server |
| `GET /v1/mcp-offers` | none | `{ servers: [{ id, name, resources, prompts, error? }] }`, enabled servers only. This starts them |
| `POST /v1/mcp-servers/:id/resource` | `{ uri }` | `{ text, shortened }`; 400 if it isn't text |
| `POST /v1/mcp-servers/:id/prompt` | `{ name, arguments? }` | `{ text, shortened }` |

In Chat agent mode, tools from enabled servers are offered as `mcp__<server>__<tool>` and every call
waits for approval (`tool_approval`).

## Model aliases (M8)

| Method & path | Body | Success |
|---|---|---|
| `GET /v1/model-aliases` | none | `{ aliases }` |
| `POST /v1/model-aliases` | `{ name (a-z0-9._-, ≤ 40, not "auto"), description?, models: [1–5 provider:model refs, in order] }` | 201 `{ alias }`; 409 if the name exists |
| `PATCH /v1/model-aliases/:id` | `{ description?, models? }` | `{ alias }` |
| `DELETE /v1/model-aliases/:id` | none | 204 |

On the gateway, `model: "pexveth/<name>"` tries the alias's models in order, skipping ones that are
unavailable or not allowed for the key (paid models need a key with `allowPaid`). A key with an
allow-list may use an alias it lists by name, or one whose models it all lists. Aliases appear in
`/openai/v1/models` with `owned_by: "pexveth-alias"`.

## Gateway (OpenAI-compatible, M4)

Base URL `http://127.0.0.1:7410/openai/v1`, `Authorization: Bearer pv_live_…`.
Works with OpenAI SDKs by setting `baseURL` and `apiKey`.

| Method & path | Notes |
|---|---|
| `GET /openai/v1/models` | `pexveth/auto` plus every model the key may use (`provider:model` ids) |
| `POST /openai/v1/chat/completions` | Plain or `stream: true` (SSE chunks ending in `data: [DONE]`; usage chunk when `stream_options.include_usage`) |
| `POST /openai/v1/embeddings` | `{ model, input: string \| string[] (≤ 2,048), dimensions?, encoding_format? }`. Needs an exact embedding model from `/models`: vectors from different models can't be compared, so there is no `auto` and no fallback |
| `POST /openai/v1/images/generations` | `{ model, prompt, size? }`. Name the maker exactly (`GET /v1/pictures/makers`), such as `cloudflare:@cf/black-forest-labs/flux-1-schnell`. `size` chooses the nearest of square, wide or tall. Returns one picture as `b64_json`. Makers that aren't on this PC need a key that allows paid models |

Request fields: **honoured** `model`, `messages` (roles `system`, `developer`,
`user`, `assistant`, `tool`; string or text-part content; assistant `tool_calls`;
`tool_call_id` on tool results), `stream`, `stream_options`, `temperature`,
`max_tokens` / `max_completion_tokens`, `tools` (type `function`, up to 128) and
`tool_choice` (`auto`, `none`, `required` or a named function). **Rejected with
400** (`unsupported_parameter`) rather than silently ignored: the legacy
`functions` field and `n` other than 1. Other fields are ignored.

**Tool calling** is passed through to the provider. Responses carry
`message.tool_calls` (plain) or `delta.tool_calls` fragments (streaming) with
`finish_reason: "tool_calls"`, exactly as OpenAI SDKs expect. PexVeth never runs
tools itself on this endpoint: your code runs them and sends `tool` messages back.
Models without tool support return the provider's error. With `pexveth/auto`,
pick a tool-capable model explicitly if fallback would land on one without tools.

`model` may be `auto` / `pexveth/auto` (routes to local, then free models,
with fallback) or an explicit `provider:model` (no fallback, since you chose
it). Paid models need a key created with `allowPaid`. A key with
`allowedModels` gets 403 `model_not_allowed` for anything else. The resolved
model is returned in the `x-pexveth-model` header and the `model` field.

Errors use OpenAI's shape `{ error: { message, type, param, code } }`:
401 `authentication_error` (missing, unknown, revoked and expired keys look
identical), 403 `permission_error`, 404 `not_found_error`, 429
`rate_limit_error` (per-key limit or provider limit), 429 `insufficient_quota` with code
`budget_exceeded` (the key's monthly budget is used up), 5xx `api_error`.
Provider error bodies are never passed through.

Every accepted request is recorded for usage (model, status, latency,
provider-reported tokens). Requests refused for authentication or
validation are not.
