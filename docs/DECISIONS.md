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

### D-011 · 2026-12-01 · Accepted: The desktop app ships and supervises its own engine (resolves D-008)
An installed app must work without anyone starting a server. The backend is
bundled into one ESM file (`backend/tsup.desktop.config.ts`) and shipped with
a Node.js runtime and PGlite under the app's resources
(`scripts/bundle-runtime.mjs`). The Rust runtime (`src-tauri/src/engine.rs`)
starts it on `127.0.0.1:7410` with `DEPLOYMENT=desktop`, which allows the
embedded database in production and refuses any host but loopback. Signing
secrets are generated on first launch and kept in Windows Credential Manager.
The engine exits by itself when the window process disappears
(`PEXVETH_PARENT_PID`), and the app stops it on exit. If the port already
answers (a developer's `pnpm dev:backend`), nothing is started. Local
providers (Ollama, LM Studio) are reachable because the engine runs on the
same PC. A hosted, multi-user deployment keeps using PostgreSQL
(`DEPLOYMENT=server`).

### D-012 · 2026-12-01 · Accepted: Studio file and process access is brokered by Rust, per folder
The WebView gets no filesystem, shell or HTTP plugin. Studio calls app
commands that take a workspace root plus a relative path. A root exists only
after the user picks it in the native folder dialog. Grants are stored under
the `runtime.` settings prefix, which the WebView cannot read or write.
Commands (terminal, Git) additionally require the folder to be trusted, which
is asked in a native Windows message box that page script cannot draw or
click. Deletes go to the Recycle Bin. Saves are atomic (temp file + rename)
and refuse to overwrite a file that changed on disk since it was opened.

### D-013 · 2026-12-01 · Accepted: The Studio assistant proposes; the user applies
The assistant has no tools that act on their own. In Agent mode it is asked
to put each change in a `pexveth-file path=...` fenced block (complete file)
and each command in a `pexveth-run` block (one line). The app parses these
into proposal cards: files show a diff against the current disk contents
with Apply/Discard, commands show Run/Skip and only run in trusted folders.
Applying keeps an in-memory checkpoint, so the Agents view can undo an edit
while the file is unchanged since. This works with every model the router
can reach, including local models without tool calling. Native tool calling
can be layered on later without changing the approval model.

### D-014 · 2026-12-02 · Accepted: The desktop engine is stopped gracefully, never killed first
Windows cannot send SIGTERM to a child process; `Child::kill` is TerminateProcess, which can leave
PGlite's files damaged (this happened to a development database during M7 work). The app now starts
the engine with a piped stdin and stops it by closing that pipe. The engine (`DEPLOYMENT=desktop`)
treats end-of-stdin as a shutdown request: it closes the HTTP server and the database, then exits.
Only if it has not exited within 8 seconds is it killed. `scripts/smoke-runtime.mjs` checks the
clean exit and that data survives a restart.

### D-015 · 2026-12-03 · Accepted: Extensions start with Skills; MCP comes later
"Extensions" ships first as **Skills**: user-owned prompt templates with `{{variable}}` fields,
stored server-side, usable from the Extensions page and from the composer in Chat. They need no
code execution and work with every model. Running third-party code (MCP servers, plugins) needs a
sandbox and permission model of its own and is tracked separately (KI-019).

### D-016 · 2026-12-04 · Accepted: Chat agent mode with server-side tools and approval pauses
In agent mode (`tools: true` on a reply) the backend offers the model a fixed set of tools and runs
the loop itself, so every model the router reaches can use them. Tools that only read the user's
own data or compute (`search_chats`, `calculate`, `current_time`, `list_projects`) run at once and
are shown as cards. Tools that reach outside PexVeth (`fetch_url`) pause the reply: the assistant
message is stored as `awaiting_approval`, and a later reply with `toolDecisions` runs the approved
calls, records declines, and continues. Every call, decision and result is stored as messages, so
the conversation is an exact record. Fetched pages are untrusted: the system prompt tells the model
never to follow instructions in tool output, and private network addresses are refused. At most 6
model turns per reply.

### D-017 · 2026-12-05 · Accepted: MCP servers as Chat tools, desktop engine only, approval per call
PexVeth can use tools from local MCP servers (stdio transport) in Chat's agent mode. Because a server
is a program running with the user's Windows permissions:
- **Desktop engine only.** Servers start only when `MCP_ENABLED` is true, which by default means
  `DEPLOYMENT=desktop` (the engine on 127.0.0.1). A production server can't turn it on. A hosted
  engine never starts programs for its users.
- **Explicit launch line, no shell features.** The user enters a program and arguments (one per line).
  `& | < > ^ % ! "` and line breaks are refused. On Windows the line goes through `cmd.exe /d /s /c`
  only so that `.cmd` shims such as `npx` start, so nothing can be reinterpreted.
- **Minimal environment.** A server inherits only an allowlist of system variables (PATH, SYSTEMROOT,
  TEMP, the user profile folders, and similar). Provider keys, PexVeth secrets and other environment
  values never reach it. Only the launch line is stored, never environment values.
- **Approval for every call.** MCP tools are named `mcp__<server>__<tool>` and always pause the reply
  for approval (D-016). Their output is untrusted, like web pages.
- **Narrow client.** PexVeth supports initialize, tools/list (with paging, up to 64 tools) and
  tools/call. Server-to-client requests such as sampling, roots and elicitation are refused, so a
  server can't make PexVeth run a model or read files for it.
- **Lifecycle.** A server starts when its tools are first needed or tested. It stops after 10 idle
  minutes, when it is disabled, edited or removed, and when the engine shuts down. Calls time out
  after 120 s and starting times out after 60 s.

### D-018 · 2026-12-19 · Accepted: Personal agents built on Chat's agent mode
A personal agent is a saved persona: name, look, instructions, model, allowed tools, conversation
starters, memory and an optional routine. Its chats are ordinary conversations with an `agentId`, so
history, approvals, branching and export work unchanged.
- **The agent's settings win.** In its chats the server uses the agent's model and tools, whatever
  the request says. The tool list is an allowlist. Approval rules belong to the tools, so an agent
  can't relax them.
- **Drafting never saves.** `POST /v1/agents/draft` asks the user's chosen model for a JSON agent and
  returns it for review. An unusable answer is an error, not a made-up agent.
- **Memory is visible.** `remember` and `forget` run without approval because they touch only the
  agent's own notes. Each call shows as a tool card, and the editor lists and deletes notes. Notes are
  given to the model marked as notes, not instructions.
- **Routines use free or local models only.** Nobody watches a background run, so a paid model is
  refused even if the agent names it. Runs happen while the engine is up, one at a time. Runs missed
  while it was off become one. A tool that needs approval leaves the chat waiting for the user.

### D-019 · 2026-12-19 · Accepted: Agents can use the PC, through UI Automation and rules enforced in Rust
An agent with the "This computer" tool can open apps, click and type. The model decides; the desktop
app acts; Rust (`src-tauri/src/computer.rs`) holds every rule, because a prompt or a web page can be
talked out of a rule and native code can't.
- **Text, not screenshots.** The model gets a numbered list of one window's controls from Windows UI
  Automation and answers "click 12". Free text-only models can do this, and no image of the screen
  leaves the PC. The text of the chosen window does go to the agent's model.
- **Permission is native and short.** A Windows dialog, which the page can't draw or click, grants 10
  minutes. Esc anywhere, Stop, or the time limit ends it, and it is checked again before every effect.
- **Off limits:** PexVeth itself, terminals, code editors, password managers, Windows settings and
  security tools, and apps running with higher privileges. Password fields are never read or filled.
  Typing is refused in File Explorer and the Start menu, whose boxes can run programs.
- **Asks every time** in a native dialog before Enter (except a plain search or address) and before
  controls named like Send, Pay, Delete, Install or OK.
- **No new engine powers.** The engine only describes the tool. The call pauses the reply like any
  approval, and the app sends the outcome back with it. An `output` from a client is ignored for tools
  the engine runs itself. Scheduled runs and shared servers are never offered the tool.
- **Direct presses first.** Controls are pressed through UI Automation where they support it, so the
  user's mouse stays theirs. The real mouse and keyboard are the fallback.
- **The companion** is a separate transparent window with its own capability file. It can show
  itself, be dragged, hide, and bring PexVeth forward. It can't control the PC.

The Windows bindings (`src/win.rs`) are generated by windows-bindgen for only the calls used. The full
`windows` crate needed more memory to compile than a small development PC has.

### D-020 · 2026-12-19 · Accepted: Voice through Groq for listening, Windows for speaking
Pressing the microphone records until the user pauses, sends that clip to Groq's Whisper with the
user's own key, sends the text as a message, and reads the answer with a voice installed in Windows.
WebView2 has no built-in speech recognition, and a local model would add hundreds of megabytes. Audio
is passed on by the engine and not stored. Only voices that run on the PC are used for speaking.

### D-021 · 2026-12-20 · Accepted: What agents may do without asking, together and for later
- **Teammates answer once, without tools.** `ask_teammate` runs another of the user's agents with its
  own persona and memory, but no tools. Agents can't call each other in circles, and nothing reaches
  outside PexVeth without the usual approval. A teammate's paid model is used only if the user allows
  paid models.
- **Fixed-address look-ups don't ask each time.** `wikipedia` and `weather` call only Wikipedia and
  Open-Meteo, so a misled model can't choose where data goes. Only the search words or place name are
  sent, and only for agents the user gave the tool. `fetch_url`, which can reach any address, still
  asks every time.
- **Notes are the user's.** Agents write and replace notes; only the user deletes them.
- **Reminders are claimed, then shown.** The app deletes a reminder before showing it, so two open
  windows can't both show it. They appear only while PexVeth is open.
- **Shared agents arrive harmless.** A shared file never carries memories, notes, a schedule or a
  model, and opening one drops PC and MCP access. The user reviews it before it is saved.
- **The companion can pass on a question**, as plain text that becomes a chat message in the main
  window. It still has no control commands. The shortcut is registered in Rust, and the plugin's own
  commands are not granted to any page.
- **Movement is decoration.** It stops with the reduced-motion setting, and it is hidden from screen
  readers because everything it offers is also an ordinary button.

### D-022 · 2026-12-21 · Accepted: Real terminals, and other AI tools inside them
Terminals use Windows' ConPTY through `portable-pty`, drawn by xterm.js. They start only in a folder the
user trusted in a native dialog, the same rule as single commands. Other AI coding tools are started by
name from a fixed list in Rust, so a page can't pass a program path, and they run in a terminal because
that is the interface all of them have. They keep their own approval prompts; PexVeth does not answer
those for the user. Agents that use the PC still can't reach any terminal (D-019).

### D-023 · 2026-12-21 · Accepted: Keys for other services are sealed in the database
MCP keys (and, later, email passwords) are encrypted with AES-256-GCM before they are stored. The key is
derived from the engine secret in Windows Credential Manager, so a copied database file reveals nothing.
Each value is tied to its row. The engine can use a secret; no endpoint returns one, only its name.
Online MCP servers need https (http only for this PC), redirects are refused, and moving a server to
another address drops its keys, because each of those could hand a key to the wrong site. Servers that
need a browser sign-in (OAuth) are not supported yet.

### D-024 · 2026-12-21 · Accepted: Pictures of a window, as a second choice
This extends D-019 for apps that expose no controls. Text stays first, because it is cheaper and its
controls have names that can be checked. A picture shows only the chosen window, drawn by Windows, so
nothing behind or over it is included. It is refused when the window shows a password field or wasn't read
completely, and the user is asked once per window in each permission. A spot in a picture has no name, so
every click on one asks, with the character standing on it. Pictures go to the model for one answer and are
never saved. The actions are offered only when the agent's model can read images.

### D-026 · 2026-12-21 · Accepted: Email and calendar through open standards
IMAP and SMTP with an app password, and iCal addresses, work with most providers without registering
PexVeth with each of them. Outlook.com accounts accept only a browser sign-in (OAuth), so they are not
supported yet. Sign-ins are checked, then sealed (D-023). Connections are always encrypted and are made only
by the desktop engine.
- **Reading runs without asking**, because the user connected the account and gave this agent the tool.
  It opens the inbox read-only, so nothing is marked as read.
- **Sending always asks**, showing the whole message. Email text is the easiest way for a stranger to
  mislead an agent, so nothing an agent reads can make it send by itself, schedules included.
- **Drafted and shared agents never get these tools**; only the user switches them on.
- Calendars are read-only.

### D-027 · 2026-12-21 · Accepted: Research reads pages without asking, because the user asked for it
Research is turned on per message by the user, so the search words and page requests are expected; asking
about each page would make it unusable. The model only chooses search words. The engine chooses the pages
(the search results), reads them through the same guarded fetch as `fetch_url` (public addresses only,
size and time limits), and numbers them. Claims are linked only to numbers that exist, so an invented
citation stays plain text. Search uses the user's own key, or Wikipedia, which needs none.

### D-028 · 2026-12-21 · Accepted: Search by meaning is chosen per project
Indexing sends every project file to the embedding model, which may be in the cloud, so it is off until
the user picks a model for that project, and the page names the provider that will receive the files.
Pieces are indexed once per model and kept. Results from words and from meaning are merged by reciprocal
rank fusion, so names and code identifiers still match exactly. If the model fails, keyword search answers.

### D-029 · 2026-12-21 · Accepted: Sync through a folder the user already shares, encrypted end to end
PexVeth has no server of its own to sync through, and it shouldn't hold people's chats. Each PC writes one
file into a folder that the user's cloud drive copies around, encrypted with AES-256-GCM under a key made
from the user's passphrase (scrypt), so the drive's owner sees only ciphertext. Secrets are not ordinary
data and never go in the file: provider keys, sign-ins, MCP servers, email accounts and reminders stay
where they were set, and a schedule runs only on the PC that set it.
- **Newest wins, a whole item at a time.** A chat changed on two PCs keeps the later version; memories and
  notes are added together. Deletions are remembered and spread, so nothing comes back.
- **Each PC files everything under its own account.** The accounts on two PCs need not be the same.

### D-025 · 2026-12-21 · Accepted: Background work is the same app with its window hidden
Closing the window hides it when the user has turned this on; otherwise it quits, as before. A separate
Windows service would need administrator rights and a second copy of every rule, and it couldn't show the
agent's character. Start-up uses the user's own Run entry, written only by Rust. Quit shows the window
first, so Studio can ask about unsaved files. A single-instance lock keeps a second start from opening the
same database.

### D-030 · 2026-12-25 · Accepted: Storage shows real sizes and gives space back only on request
Settings → Storage lists what each kind of data takes for the signed-in account, measured with
`pg_column_size` (the size as stored, compression included), plus the size of the database folder on disk.
Compacting (`VACUUM FULL`) and clearing old activity are buttons, never automatic, and only in the desktop
app, where the database belongs to the PC's owner; a server reports sizes but refuses both. Compacting
reports the data files before and after, without the working log (`pg_wal`): Postgres keeps up to about
80 MB of that and reuses it, and PGlite can't change that limit while running, so counting it would make a
compaction look as if it grew the folder. Clearing activity removes only the user's own entries, never the
last 30 days, and records that it happened.

### D-031 · 2026-12-25 · Accepted: Local models are managed through Ollama's own API
Settings → Local models lists, downloads, removes and speed-tests models through Ollama on this PC
(`/api/tags`, `/api/pull`, `/api/delete`, `/api/generate`) instead of bundling a model runtime, which
would add gigabytes to the installer. Whether a model fits is estimated from its download size × 1.2 plus
0.5 GB, against dedicated graphics memory (read from the display adapter registry keys, because WMI caps it
at 4 GB) and total memory minus 2.5 GB for Windows. Suggested models show approximate sizes from the Ollama
library; the real size comes from Ollama after the download. Speeds are Ollama's own timings, never
estimates. PexVeth doesn't install Ollama itself; it shows the official download and the winget command.
Downloads and removals change the PC, so they work only in the desktop app.

### D-032 · 2026-12-25 · Accepted: Workflows run inside the engine, step by step, and ask before acting for you
Workflows are PexVeth's own automation builder in the spirit of n8n: a trigger (by hand, schedule, webhook,
new email) and steps (AI, agent, web request, condition, set fields, wait, approval, read inbox, send email,
post to chat) joined on a canvas. They run in the desktop engine, not a separate service, so they share its
accounts, models and approvals.
- **Each run keeps its place.** Steps run in dependency order; a run stores every step's result, so a wait
  or an approval pauses it and it carries on later, even after a restart. A run uses the graph as it was
  when it started.
- **Nothing leaves without the usual consent.** Send email shows the whole letter and waits for a yes,
  unless every recipient is on that step's own list. Ask me first pauses until answered. AI and agent
  steps use free and local models only, because nobody is watching; agents answer without tools.
- **Placeholders are text, never code.** `{{key.path}}` fills in earlier results; there is no code step,
  because Node's `vm` is not a security boundary.
- **Secrets stay sealed.** HTTP header values are sealed to the workflow and never sent back; the webhook
  token is stored as a digest for lookup and sealed for display, and can be renewed.
- **Limits.** 50 steps, 15 minutes a run, 30 starts a minute per workflow, 1 MB per web answer, 200 runs
  kept per workflow, email checked every 5 minutes. Desktop only: steps act as the PC's owner.

### D-033 · 2026-12-26 · Accepted: Studio's review and fix loop is driven by clicks, not autopilot
Source control gains **Review and fix**: an AI review of the uncommitted changes (bugs, security, edge
cases; style is ignored), the project's own test command, a fix proposal, and a commit message. Each step
waits for a click: the review reads only, the test command is the user's own text (detected from
package.json, Cargo.toml, go.mod, pyproject and others, then saved per folder) and runs in the terminal
panel where it can be watched, and fixes are full-file proposals applied through the assistant's change
history, so they can be undone. A fix may only touch files the model was shown; anything else is dropped.
The loop stops offering fixes after five, so a model that can't fix something doesn't go round forever.
It uses the chat's chosen model and paid setting, as the assistant does.

### D-034 · 2026-12-26 · Accepted: Knowledge searches in place, indexes only folders, and asks before files leave the PC
**Knowledge** is one search over chats, project files and notes, agent notes, memories, folders the user
adds, and (when ticked) the inbox. Data already in the database is searched where it is, with Postgres
full-text search, so results are always current and nothing is copied that a deletion could leave behind.
Folders are read by the engine on this PC into `knowledge_chunks` with a stored keyword index; files are
read again only when their time changes, dependency and build folders are skipped, and whole drives and
Windows folders are refused. Search by meaning is per folder: a model on this PC needs nothing, but an
online model receives every file's text, so the user must agree first and the engine refuses without it.
Email is searched live over IMAP rather than stored. Results from each place are merged by rank. **Answer**
sends only the top results to the chat's chosen model and asks for [n] citations; it says so when the
results don't hold the answer. Matched words come back marked «» and are shown as text, never HTML.

### D-035 · 2026-12-26 · Accepted: Phone access through a Cloudflare quick tunnel, behind a gateway and our own encryption
Settings → Sync → **Phone access from anywhere** starts cloudflared (installed by the user; PexVeth doesn't
download programs) as a free quick tunnel: no account, a new trycloudflare.com address every start, off
until turned on and stopped when PexVeth closes. The engine still listens only on 127.0.0.1.
- **The tunnel reaches a gateway, not the engine.** A second listener on 127.0.0.1 serves the companion
  page, `POST /x`, and (only if the user ticks it) workflow webhooks; everything else is 404. Through `/x`
  only the companion's routes pass: pairing, token refresh, device sync, chats. No password sign-in, no
  account creation, no settings, keys, files, terminals, workflows or the tunnel's own controls.
- **End to end.** Each start makes a 32-byte key that lives in the engine's memory and in the QR code's
  `#fragment`, which browsers never send. The page seals every request (method, path, token, body) with
  AES-256-GCM; the gateway refuses anything it can't open, anything older than two minutes, and any
  repeated nonce, so without the QR code nothing, not even pairing, gets through. Cloudflare sees only
  sealed blobs posted to `/x`. It does serve the page's code, so this guards against reading, not against
  a relay that rewrites the page; the KI says so.
- **Pairing still applies.** A phone also needs a one-time pairing code, which the QR code can carry.

### D-036 · 2026-12-26 · Accepted: A forgotten password is reset with recovery codes, not email
PexVeth's engine runs on the user's PC and has no mail server, so it can't send a reset link. Instead the
user makes ten recovery codes while signed in, after typing the password again. Each is about 79 random
bits, shown once, stored as a digest and works once. Spending one sets a new password and ends every
session, in one transaction. Guesses count towards the same limits as sign-in. Changing the password ends
every other session. Neither route is reachable through the phone tunnel's gateway. Someone with neither
the password nor a code can't get in; the app says so before it matters.

### D-037 · 2026-12-26 · Accepted: Backups are encrypted files that restore by adding, never by replacing
A backup is a sync snapshot (D-029) plus workflows and model aliases, sealed the same way with a passphrase
and written to a folder the user picks. It is written beside its final name, read back and opened before it
counts. Daily backups run while PexVeth is open; only the newest N of the same account are kept, and nothing
else in the folder is touched. Restoring runs in one transaction, brings back items deleted since, updates
older ones and leaves newer ones alone. Restored items count as changed now, or another synced PC would
delete them again. Workflows come back switched off, without their webhook address. Provider keys, API keys,
sign-ins, MCP servers and email accounts are left out, and secret header values open only on the PC that
sealed them.

### D-038 · 2026-12-26 · Accepted: PDFs and office files are read by the engine, as text only
`services/documents` turns PDF, DOCX, XLSX, PPTX, ODT/ODS/ODP and EPUB files into text for chat attachments,
projects and Knowledge. PDFs use pdf.js (through `unpdf`); the others are zip files of XML, unpacked with
`fflate` and read directly. Macros, scripts and links are never run or followed. Limits: 20 MB a file, 150 MB
unpacked, 1,000 pages, 500,000 cells. Text that had to be cut says so. There is no text recognition for scans.

### D-039 · 2026-12-26 · Accepted: Studio pushes and pulls, but never by force
Fetch, pull and push run Git directly in trusted folders, each after a click. A pull is fast-forward only
unless both sides have commits, when the button says **Pull and merge**. A merge that conflicts is aborted,
so files are never left half merged. There is no force push in the runtime at all. Signing in is left to Git
(on Windows, Git Credential Manager); PexVeth neither asks for nor stores the password, and it removes
credentials from addresses and error messages before showing them.

### D-040 · 2026-12-26 · Accepted: Agents side by side work in Git worktrees beside the project
Each agent gets a worktree in `<project>.worktrees/`, on an `agent/…` branch from the last commit, so it can't
touch the user's files or another agent's. A copy inherits the project's trust, because it holds the same
code. AI coding tools start in a terminal with the task typed but not sent: the tool may first be asking
whether to trust the folder, and that answer is the user's. Chat models write files without asking, but only
into their copy, and never over a file they weren't shown. A copy is not a sandbox: running tests runs the
model's code on the PC, so it is off until ticked and says so. Merging makes one merge commit, or is undone
if it conflicts. Only copies PexVeth made can be merged or deleted, and deleting asks first.

### D-041 · 2026-12-26 · Accepted: Limits on PC control only ever tighten
Risky controls were recognised by English names only (KI-021). They are now matched in over 20 languages, by
the developer's id for the control (usually English), and a button whose name can't be read at all asks too.
The user can also have every step ask, or list the only apps agents may use. The page passes these limits
with the request for permission, the native dialog states them, and Rust enforces them. They can only add
questions or remove apps, so a compromised page gains nothing by changing them. A list of apps can't be
complete in advance, so opening another one asks, and a yes covers that app until the permission ends. No
word list is complete: this lowers the risk of a wrong click, and Esc and the time limit remain.

### D-042 · 2026-12-26 · Accepted: Logs stay on the PC, and reports are sent by hand
Crashes in the desktop shell, errors in the page and the engine's own log are kept in the app's log folder
and shown in Settings → Diagnostics. Email addresses, keys, tokens and the user's home folder are removed
when written and again when read. There is no crash reporting service: a report is text the user reads in
full, copies, and can paste into a public GitHub issue. An automatic service would need a server, and this
app's promise is that nothing leaves the PC unasked.

### D-043 · 2026-12-26 · Accepted: The app installs only updates signed with the project's key
Release builds carry the public half of an updater key and install an update only if its signature matches,
so a changed file on GitHub is refused. The private half exists only as a repository secret. Checking and
installing each wait for a click. Before the installer runs, the engine is stopped cleanly, since the
installer replaces its files. Builds without the key, including those from source, link to the release page
instead. The same workflow signs the installer for Windows when a certificate is present. It makes a draft
release; publishing is a person's decision.

### D-044 · 2026-12-26 · Accepted: Workflow code runs in QuickJS inside WebAssembly
A code step can't use Node's `vm`, which is not a security boundary, and a separate process would still have
the user's files and network. QuickJS compiled to WebAssembly has neither: it receives earlier results as
JSON, returns JSON, and is stopped after 2 seconds or 64 MB. It adds about 0.6 MB to the engine.
It runs on a thread of its own, without the engine's environment, so other requests are answered while
code runs and the thread can be ended whatever the code does. A repeat
runs the steps on its **Each** branch once per item, in order, and its **Then** branch afterwards. Those inner
steps belong to it alone and can't pause, so an email inside one is sent only to addresses allowed in
advance. If PexVeth closes during a repeat, the repeat starts again from its first item, like any other
unfinished step.

### D-045 · 2026-12-26 · Accepted: The picture maker is always named, never automatic
Text answers can fall back between free models because the cost is known to be zero. Pictures can't: only a
Stable Diffusion WebUI on this PC is certainly free, Cloudflare has a daily allowance and then bills, and a
custom endpoint bills per picture. So the user or caller names the maker, nothing falls back to another,
and gateway keys need paid models allowed for anything not local. Nothing is stored in the chat unless a
picture came back, checked by its first bytes and kept under 5 MB. Generated pictures are not sent to text
models as context, so the chat doesn't suddenly need a vision model.

### D-046 · 2026-12-26 · Accepted: How the test lab marks and orders models
Exact rules (contains, equals, pattern, JSON) mark right or wrong; anything looser needs a judge model the
user picks. The judge sees the request, what a good answer does, and the answer, but not whose it is, and
is told to ignore instructions inside it. A failed answer counts as 0, while one the judge couldn't mark is
left out, because that says nothing about the model. There is no fallback, or another model's answer would
be marked. Free tiers limit requests per minute, so the lab waits and asks again before calling it a failure. Order is by quality in bands of two points, then cost, then the middle answer's time. Unknown
prices are shown as unknown and never as free. Patterns run in the workflow sandbox (D-044), because a badly
written one can run for ever. Choosing a paid model is consent (D-002); the number of requests is shown first.

### D-047 · 2026-12-26 · Accepted: Inline suggestions are opt-in and prefer real gap-filling
Suggestions send code on every pause, so they are off until turned on, and the menu says what is sent and
where. The automatic choice uses only free models; picking a paid model is consent. Files that usually hold
secrets are never sent, neither as the open file nor as context. Ollama models that support it get a real
fill-in-the-middle request, which is faster and better than chat; one that refuses is remembered and asked
through chat. Answers are cleaned of fences and repeats before they are shown, and nothing enters the file
until it is taken.

### D-048 · 2026-12-26 · Accepted: From a GitHub issue to a draft pull request, with one approval
Issues feed the side-by-side agents (D-040), so the work happens in a copy and is tested there. Issues are
written by other people: their text is framed as material, the user sees the whole task before starting, and
the agent can only write files in its copy. The approval is one form, reachable only with the changes on
screen, that names the repository and says who will see it. It then commits, pushes with the Git sign-in the
PC already has, and opens a draft by API with the user's token, which is sealed like other sign-ins (D-026).
The app has no code that merges, closes, comments or force-pushes.

### D-049 · 2026-12-26 · Accepted: Agents browse in a window of their own
The engine drives the Edge or Chrome already on the PC over the DevTools protocol, with no new dependency.
- **Pipe, not a port.** A debugging port would let any local program take over the browser and its sign-ins.
- **Own profile**, beside the database. Agents have only the sign-ins the user makes in that window.
- **Sites.** The first visit to each site (exact host, ignoring `www.`) waits for approval and lasts until the
  window closes. While an agent acts, page navigations to any other site are stopped before the request is
  sent, redirects included. Pages the user opens there themselves aren't read until allowed.
- **Actions.** Links, GET searches, filling in fields and boxes inside forms run freely. Everything else that is
  pressed asks each time, and the card names the thing and the site from what the page said, not from the
  model. The press is refused if that number no longer stands for the same thing. By web convention links
  don't change anything; a site that breaks it (a "delete" link) isn't caught.
- **Never:** passwords, card fields, one-time codes, file pickers, downloads. Questions from a page are
  answered Cancel. Page text is given to the model as data.
Our script runs in an isolated world, which pages can't see or change. Frames inside pages aren't read.

### D-050 · 2026-12-26 · Accepted: Teaching a workflow by showing
Recording happens in the same window: real clicks and typing only, never a password field. Each target keeps its
place and what it says; on replay the place must still say the same, or exactly one other thing must, else the
step fails and names what it couldn't find. Pressing the wrong button is worse than stopping. A recorded
workflow runs without asking, as its other steps do, but only on the sites its own Open steps name.

### D-051 · 2026-12-26 · Accepted: Code intelligence through language servers
Rust starts a language server and frames its messages; the protocol lives in Studio (`lsp.ts`), which needs only
six requests, so no client library was added. Only five known programs can be started, from the project's own
`node_modules/.bin` or PATH, and only in a trusted folder, since a server may run the project's configuration.
PexVeth downloads none: it shows the command to run. A server may not change files by itself
(`workspace/applyEdit` is refused). A rename is applied to open editors only, all files or none, and refused if any
part lies outside the folder. Code stays on the PC.

### D-052 · 2026-12-26 · Accepted: Speech to text on this PC, and meeting notes
The engine looks for a Whisper server on `WHISPER_BASE_URL` (port 8080 by default) and sends recordings only to one
that identifies itself. It comes before Groq, and a failure there is reported, never sent to Groq instead. PexVeth
doesn't download Whisper or a model; it says what to run. Recordings are 16 kHz WAV, the one format whisper.cpp reads.
Meetings are cut at pauses in the page and sent piece by piece, so the text grows during the meeting and a crash
loses seconds. Pieces wait in memory while Whisper can't be reached. The PC's sound comes from Windows' own screen
sharing, whose picture is switched off and not used. "Me" and "Others" are the two sound sources, not recognised
voices. Notes are made only when asked, with the model chosen in Chat; long transcripts are condensed in parts.

### D-053 · 2026-12-26 · Accepted: The assistant carries tasks through, with the user deciding how far
Studio's assistant works in steps: a reply's blocks are carried out, the results go back, until a reply has none (at
most 40 steps; a reply that repeats itself ends it). The loop lives outside the page, tied to the open folder. Blocks
stay plain text rather than tool calls, so every model works, free ones included. Three levels say what needs no
click: nothing (the start for each folder, never remembered), edits, or edits and plain checks. A command is a check
only if it is on a short list and has nothing for cmd.exe to interpret; anything else asks. Edits are find-and-replace
that must match exactly once: guessing where a change belongs is worse than asking again. What the user says while it
works is handed over at the next step. Commands still running after five minutes are left running and reported so.

### D-054 · 2026-12-26 · Accepted: Fixes from language servers go through the editor, like renames
A fix the user picks is applied to open tabs, unsaved, all files or none. Some servers do their work through a command
and ask PexVeth to change files; that is refused except while a command the user has just chosen is running. Problems
are sent back with the positions the editor tracked while typing, not those the server last reported.

### D-055 · 2026-12-26 · Accepted: Previews run in a page served by the engine
The app forbids inline scripts, and a frame made inside it (`srcdoc`) inherits that, so previews never ran in the
installed app. Loosening the app's own rules was no option. The engine serves an empty page at `/preview` with rules
of its own: no origin, no storage, no connections; the app hands it the page by message. `frame-src` in the app's
rules keeps that frame on the engine's address. With the user's click, one preview may load from https addresses,
never from this PC. Mermaid and React are handed over as text and run only in there, not in the app. The browser tests
now run under the installed app's rules, so the next such surprise shows up in a test.

### D-056 · 2026-12-26 · Accepted: The user picks MCP resources and prompts; the model can't
Tools are for the model and need approval per call. Resources and prompts are different: the user chooses one in the
message box, and its text goes into the draft, where it can be read, changed or removed before anything is sent. That
choice is the approval. The model isn't told what resources exist and can't ask for them. Text over 150,000 characters
is cut with a notice, and pictures and other binary content are refused.
