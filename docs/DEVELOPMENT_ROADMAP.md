# Development Roadmap

A milestone is complete only with evidence: typecheck, lint, tests and build
all pass, and every item below is ✅ with a test or a manual verification
note. ⏳ means in progress, ⬜ means not started.

## Milestone 0: Discovery and architecture ✅
- ✅ Environment inspection (see `TESTING.md` §Environment)
- ✅ Repository with frontend / backend / packages separation
- ✅ Architecture, decisions, DB design, security, design-system docs
- ✅ Shared packages: types, schemas, utils, provider contract, API contract
- ✅ Design tokens + base components
- ✅ Backend dev environment: Fastify, Zod config, PGlite, Drizzle, migrations
- ✅ Local SQLite foundation in the Rust runtime (code)
- ✅ First Windows build (MSVC installed; `cargo test` 23/23)
- ✅ Initial test suite: 62 tests green; typecheck, lint and build green (see TESTING.md)

## Milestone 1: Desktop foundation ⏳
- ✅ Shell: custom title bar, nav rail, command palette, status bar (M0)
- ✅ Resizable panels: `SplitPane` in shared-ui (pointer + keyboard, ARIA window splitter; 4 tests)
- ✅ Notifications: toast stack with polite/assertive live regions, hover pause, errors persist (2 tests)
- ✅ Account menu in title bar; sign-in / create-account dialog (3 UI tests)
- ✅ Auth backend: register, login, refresh rotation with reuse detection, logout, me,
  sessions list + revoke, rate limiting, audit events (9 integration + 7 unit tests)
- ✅ Client session: single-flight refresh, transparent retry on 401, offline-safe sign-out (9 tests)
- ✅ Refresh token in Windows Credential Manager (`credentials.rs`; Rust tests)
- ✅ Settings framework: section routing via store; Account, Appearance, Diagnostics working
- ✅ `.env` loading (KI-007) and optional JSON log file (`LOG_FILE`) for the backend
- ⬜ Rust-side file logging (tauri-plugin-log) and log viewer in Diagnostics
- ✅ Per-window command restriction via Tauri app manifest (KI-005 resolved)
- ✅ Bundled local engine started and stopped by the app, provider keys in Credential Manager (D-011; smoke test)
- ✅ Update checker against GitHub releases (Settings → Updates; opens only this project's release pages)
- ✅ Keyboard shortcuts reference (Settings)
- ⬜ Signed in-app auto-update (KI-014); installs over the previous version keep data
- ⬜ Playwright E2E harness against `dev:web` (KI-006)
- ⬜ Vendor Anka/Coder font files (KI-004)

## Milestone 2: Shared AI infrastructure ⏳
- ✅ One OpenAI-compatible adapter covering Groq, OpenRouter, NVIDIA NIM, Cloudflare Workers AI,
  Ollama, LM Studio and any custom endpoint (keys from backend env only)
- ✅ SSE stream parser (chunk splits, CRLF, comments, multi-line data)
- ✅ Error taxonomy mapping (auth, rate limit, quota, context length, not found, content filter,
  network, timeout, cancelled) with retry-after support
- ✅ Model catalog with honest free/paid/local labels (unknown price ≠ free), cached, failures shown as unavailable
- ✅ Router: explicit or auto selection, jittered retries, per-provider circuit breaker, fallback only
  before first token and never to paid models without consent
- ✅ Contract tests against a local fake provider server (21 tests; no real provider is called)
- ⬜ Native (non-OpenAI) adapters where a provider's OpenAI layer lacks features (tool calls, vision)
- ⬜ Per-user provider quotas

## Milestone 3: PexVeth Chat ⏳
- ✅ Conversations stored server-side: create, list (pinned first), rename, pin, delete, owner isolation
- ✅ Streaming replies with visible model, fallback badge, retries, errors, stop, regenerate
- ✅ Partial / failed answers stored honestly; answer saved before the stream closes
- ✅ Chat UI: resizable conversation list, model picker (free/local/paid labels, paid opt-in),
  safe Markdown renderer (no HTML injection), code blocks with copy
- ✅ Search across titles and messages with snippets (backend + UI; 2 tests)
- ✅ Text and code file attachments (read locally, binary refused, safe fences; tests)
- ✅ Edit any earlier message and resend (replaces the rest of the thread; tests)
- ✅ Model comparison: one prompt on 2–4 models side by side, speed and token stats, keep the best as a chat (6 tests)
- ✅ Images in messages for vision models (paste or attach; stored; vision-only routing; 6 tests)
- ✅ Branch any answer into a new chat (5 tests)
- ✅ Folders: file, rename, merge, remove without losing chats (2 tests)
- ✅ Research with citations (D-027): Brave, Tavily or Wikipedia; numbered, linked, stored sources (4 engine tests, 1 UI test)

## Milestone 4: PexVeth API ⏳
- ✅ API keys: shown once, HMAC-SHA256 digest with pepper, prefix display, expiry, revoke,
  per-key model allow-list and paid policy, per-key rate limit
- ✅ OpenAI-compatible gateway `/openai/v1/chat/completions` (plain + streaming) and `/openai/v1/models`
- ✅ Request log and usage (provider-reported tokens only; missing usage counted separately)
- ✅ API workspace UI: quickstart, key management, usage
- ✅ Tool calling passthrough (`tools`, `tool_choice`, `tool_calls`, `tool` messages; plain and streaming; 4 tests)
- ✅ Model aliases with backup chains (`pexveth/<name>`; 6 tests)
- ✅ Per-key monthly spending limits from reported tokens and published prices (8 tests)
- ✅ Embeddings endpoint: exact model only, budgets and allow-lists apply (2 tests)

## Milestone 5: Studio core ⏳
- ✅ Open folder via native dialog; recent folders; per-folder grants (D-012; Rust tests)
- ✅ File explorer: lazy tree, new file/folder, rename (F2), delete to Recycle Bin with confirmation
- ✅ CodeMirror 6 editor: tabs, syntax highlighting for 10+ languages in brand colours (AA-checked),
  search/replace, multi-cursor, bracket matching, Ctrl+S, unsaved markers and close prompts
- ✅ Atomic saves with on-disk conflict detection (reload or overwrite)
- ✅ Quick open (Ctrl+P, file-name-first fuzzy ranking) and search in files
- ✅ Source control: branch, changes, per-file diff, commit all, `git init` (trusted folders)
- ✅ Git staging and branches: Staged and Changes lists, stage/unstage per file or all, commit only
  what's staged, switch and create branches (Git's refusals shown as-is; nothing stashed) (Rust + 4 UI tests)
- ✅ Terminal panel: commands in the folder with live output, stop, history (not a TTY, KI-013)
- ✅ Terminal input and `cd`: type input into a running command (Enter sends a line, Ctrl+Z ends input); `cd` changes the folder
  for later commands and can't leave the project; assistant commands always run at the root without input (Rust + 5 tests)
- ✅ Multi-file assistant: all open files as context (active first, 60k-character budget, left-out files named);
  change sets for replies touching several files: Apply all (in order, stops at the first failure), Discard all, Undo all (newest first) (4 tests)
- ✅ Commit history: paged log, one commit's changes, one file's history across renames (Rust + UI tests)
- ✅ Real terminals (ConPTY + xterm.js) with tabs; they survive hiding the panel (Rust test on a real console + UI test)

## Milestone 6: Agent ecosystem ⏳
- ✅ Studio assistant with Ask and Agent modes using any routed model; context is the open file and selection
- ✅ Proposed edits as diffs with Apply/Discard; proposed commands with Run/Skip (D-013; 7 unit tests)
- ✅ Agents view: running commands with stop, applied changes with diff and undo
- ✅ Chat agent mode: tools with approval pauses, stored as an exact record (D-016; 14 tests)
- ✅ AI coding tools (Claude Code, Codex, Gemini, Antigravity, OpenCode, Cursor, Aider) in a terminal, listed and
  stopped from Agents; MCP servers as tool sources (D-017)

## Milestone 7: Shared ecosystem ⏳
- ✅ Projects: shared instructions applied to every reply in a project's chats; move chats in and out;
  deleting a project keeps its chats (4 integration tests)
- ✅ Skills (Extensions): templates with `{{fields}}`, starter library, fill-in dialog with live preview,
  insert into Chat from the composer (3 tests)
- ✅ Skill files: export and import skills as versioned JSON (`pexveth.skills` v1); imports are
  previewed and never overwrite (exact copies skipped, name clashes renamed) (5 tests)
- ✅ Model browser: every reachable model with search, cost and capability filters, sort by context or price;
  Use in Chat (paid only when allowed) and Copy id for the API (6 tests)
- ✅ Command palette actions: new chat, open any chat, use a skill, agent tools on/off, settings
  pages, copy the API base URL (5 tests)
- ✅ Integrations: live status of every provider, local runtime, the API and the engine (real checks only)
- ✅ Chat export as Markdown (copy or download; tests)
- ✅ Project files and notes: relevant excerpts added to project chats, shown as “Using project files” (6 tests)
- ✅ Agents on the move and ten powers (D-021): playground and livelier companion, teamwork, notebook, reminders,
  Wikipedia, weather, desktop question box, global shortcut, change in words, sharing, longer tasks.
- ✅ Agents using the PC (D-019): open apps, click and type under native rules, with an animated companion on the
  desktop that goes where it works (6 Rust, 8 UI and 2 engine tests)
- ✅ Pictures of a window for apps without controls (D-024): asked first, never stored, vision models only (2 Rust, 2 UI/engine tests)
- ✅ Email and calendar for agents (D-026): IMAP, SMTP and iCal, every email approved (7 engine tests against a real protocol server, 2 UI tests)
- ✅ Background work (D-025): tray icon, start with Windows, single instance (2 Rust, 1 UI test)
- ✅ Voice conversations (D-020): speak, hear the answer, keep talking (4 tests)
- ✅ Personal agents (D-018): draft from one sentence, templates or by hand; persona, look, model, tool allowlist,
  starters, memory and scheduled routines on free models (13 tests)
- ✅ MCP servers (D-017): add local stdio servers, test them and list their tools, offer them in Chat agent
  mode with approval for every call; desktop engine only (11 tests)
- ✅ Online MCP servers (Streamable HTTP) and sealed per-server keys (D-023; 3 engine tests, 1 UI test)
- ✅ Search by meaning over project files (D-028; engine and UI tests)
- ✅ Sync between PCs through a shared folder, encrypted (D-029; 3 engine tests across two engines, 1 UI test)
- ✅ Backups, password recovery, documents in chat, log viewer, first-run setup (D-037 to D-044)
- ✅ Studio: Git push and pull, inline completion, assistants racing on copies, GitHub issues to draft pull requests,
  code intelligence (D-047, D-048, D-051)
- ✅ Pictures, model lab, code and repeats in workflows, a browser for agents that learns by watching (D-045, D-046, D-049, D-050)
- ✅ Speech on this PC and meeting notes (D-052)
- ⬜ MCP resources/prompts and OAuth (KI-019)
## Milestone 8: Stabilization & Windows beta ⏳
- ✅ Graceful engine shutdown so the local database is never left damaged (D-014; smoke test)
- ✅ Large-screen UI pass: 15 px base type, full-width layouts, labelled navigation, cards with depth
- ✅ Accessibility pass: AA contrast for all text tokens in both themes (automated check), skip link,
  named and announced workspace region, focus-trapped dialogs (5 tests)
- ✅ End-to-end tests, CI, signed updates and crash reports built (D-043, KI-014)
- ⬜ A certificate and first signed release, screen-reader audit on real assistive tech, performance budget

Scope for M3–M8 is as defined in `PRODUCT_REQUIREMENTS.md` §Milestones.
Chat (M3) and API (M4) come before Studio (M5) on purpose, so the product
does not drift into being IDE-only.
