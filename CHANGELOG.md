# Changelog

All notable changes are recorded here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning: SemVer, pre-1.0 while in milestones.

## [Unreleased]: Milestones 1–8

### Added (files and prompts from MCP servers)
- A plug button in the message box brings in files, records and ready-made prompts from your MCP servers. Prompts ask
  for what they need, and everything lands in the message box for you to read before you send it.

### Fixed (message box)
- The message box has a full line of its own, with the buttons below it. Beside them it could shrink to a few letters
  wide in a normal window.
- In a low window the message box and Settings could be out of sight. Both now stay in view down to the smallest size.

### Fixed (dialogs)
- Pressing Enter in a dialog opened from the message box, such as a skill's, could send the unfinished message.

### Fixed (chat on slow computers)
- Pressing Enter right after an answer finished could do nothing until the chat list had been refreshed, and a list that
  arrived late could close a chat you had just started.

### Added (tests in Studio)
- A **Tests** panel finds the folder's Vitest, Jest, pytest, Cargo and Go tests, runs them, and shows what failed and
  why. Click one to go to its line, run one file again (Vitest, Jest, pytest), or have the failures fixed by the
  assistant.

### Added (Canvas that runs, draws and changes)
- Canvas now runs React components and draws Mermaid diagrams, besides web pages, pictures and formatted text. So does
  **Preview** on code in a chat.
- Say what to change and Canvas makes a new version; step back and forth between versions. If something fails, it
  shows the error with **Fix it**.
- Previews are offline. If one wants something from the internet it says what, and you can allow it that once.

### Fixed (previews and Canvas in the installed app)
- Pages shown in Canvas couldn't run their scripts in the installed app, whose rules forbid them; buttons did nothing.
- The chat no longer runs into Canvas beside it, and the message box stays usable there.

### Added (quick fixes and tidying in Studio)
- `Ctrl+.` in the editor offers what can be done about a problem or a piece of code: add a missing import, remove what
  isn't used, extract a function and more, from the language's own server. Changes appear unsaved, all or none.
- Any problem can go straight to the assistant, or all errors at once from **Code** at the bottom.
- `Shift+Alt+F` tidies the file, keeping its indentation, where the language's server can.

### Fixed (error underlines in Studio)
- Errors found by a language server were listed at the bottom but never underlined in the code: two versions of the
  editor library were installed, and one didn't know about the other's marks.

### Added (naming files, and earlier chats in Studio)
- Type `@` and part of a name to point the assistant at a file; it reads it at once, open or not.
- Studio keeps your last 30 chats with the assistant in each folder, on this PC. Open one to go on with it, with its
  changes still undoable. Each folder now starts with its own chat.

### Added (an assistant that finishes the task)
- In Studio's Agent mode the assistant now carries a task through: it looks around, makes a change, runs the tests,
  reads what failed, fixes it and goes on until it is done. It keeps going while you are elsewhere in PexVeth.
- You choose how much it does without asking: **Ask each time** (as before, and the start for every folder), **Edit
  freely**, or **Edit and test**. Other commands always ask, unless you allow that exact command.
- It writes down a plan and ticks off the steps; you can tell it something while it works; Stop ends it and its
  command; and one button undoes the whole task.
- It hears about errors the code checker sees in files it changed, if a language server is installed.
- Ask mode can look through the folder too, but never changes anything.

### Fixed (commands in Studio)
- The output of a very quick command, or of one running while the terminal panel was closed, could get lost.

### Fixed (Studio with the newest Edge engine)
- Studio could close with “This workspace hit an error” on the newest versions of the Windows web engine as soon as
  the assistant had something to show.

### Added (an assistant that knows the project)
- Studio's assistant changes just the lines it means to, instead of writing whole files again: faster, cheaper, and
  it works on long files. If the lines it looks for aren't there exactly once, nothing is changed and it says so.
- It follows the project's own rules: `PEXVETH.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, Cursor, Windsurf and
  Copilot rule files. It also knows which files the project has.
- Files that usually hold passwords or keys, such as `.env`, are never sent, even when open.
- Changed files keep their Windows line endings.

### Added (offline voice and meeting notes)
- Speech can stay on this PC: PexVeth finds a running Whisper server (whisper.cpp, or one that speaks OpenAI's API)
  and uses it for talking in Chat and for meetings. Without one, your Groq key works as before.
- Knowledge has **Meeting notes**: record your microphone and, if you like, what the PC plays. What is said is
  written down while you talk, with who and when. Then **Write notes** gives a summary, decisions, to-dos and open
  questions to edit, save as a file, or ask about in Chat. The sound is never stored. Meetings can be searched and
  are part of backups.

### Added (code intelligence)
- Studio understands TypeScript, JavaScript, Python, Rust, Go, C and C++ through their language servers, if you
  have them installed: errors as you type, help when you point at a name, better completion, **F12** or Ctrl+click
  to a definition, **Shift+F12** for every use, and **F2** to rename everywhere. A rename opens every changed file
  unsaved, so you look before saving. **Code** in the bottom bar lists problems and says how to install a server.

### Added (a browser for agents, and teaching by showing)
- Agents can have a **Browser** tool: a separate Edge or Chrome window with a profile of its own, where they
  read pages, follow links, search and fill in forms. They ask before each new site and before every button,
  and the approval card says what would be pressed. Passwords, card details and codes are left to you.
- Integrations shows that browser: open it to sign in yourself, see which sites agents may use, and forget
  everything it knows.
- Workflows can **Use a website**: press Record, do the task once, and PexVeth notes the steps so you can edit
  them, put earlier results into them, and read text off the page for later steps.

### Added (GitHub issues and pull requests)
- Connect GitHub in Integrations with a token limited to the repositories you choose. In Studio, **Agents side
  by side** can then start from an open issue, and **Pull request** pushes the copy's branch and opens a draft
  linked to the issue. You see the changes and edit the text first; PexVeth never merges, closes or comments.

### Added (suggestions while typing)
- Studio can suggest code as you type. **Tab** takes a suggestion, **Ctrl+→** one word, **Esc** dismisses it.
  It is off until you turn it on in the bottom bar, where you choose the model: the quickest free one, or one
  on this PC so your code never leaves it. Files that hold keys, such as `.env`, are never sent.

### Added (model test lab)
- **Model test lab** in API: write your own prompts and what a good answer is, run them on up to eight models,
  and see quality, typical time and cost side by side, with every answer. Answers are marked by exact rules
  or by a model that isn't told whose answer it is reading. Save the resulting order as an alias in one click.
  Tests are part of encrypted backups.

### Added (pictures)
- **Picture** in Chat: describe a picture and get one, square, wide or tall. Save it, or say what to change.
  It uses Stable Diffusion WebUI on this PC (free), Cloudflare, or your custom endpoint's image model, and
  always shows which one and whether it may cost money.
- Workflows can make a picture, and apps can use `POST /openai/v1/images/generations` with a PexVeth key.

### Added (workflow code and repeats)
- **Run code**: a workflow step in JavaScript that shapes earlier results. Say what it should do and a model
  writes it. It runs in a sandbox with no files, no web access and a time limit.
- **Repeat for each**: do the next steps once for every item in a list, such as each email or web page,
  then carry on with all the results. A new template reads several web pages and posts one overview.

### Added (first run)
- The first time PexVeth opens, it takes you through making an account, getting a free model (on your PC,
  with the download shown, or with a provider key) and starting your first chat. You can skip it.

### Added (logs, problem reports and updates)
- **Settings → Diagnostics** shows the app's and engine's logs, with a filter for problems, and says if
  PexVeth crashed last time. Emails, keys and your user name are removed. You can write a report, read all
  of it, copy it and post it yourself; nothing is ever sent for you.
- Release builds can **install updates themselves**, after checking the update's signature.
- GitHub now runs every check on each change, and builds a signed installer into a draft release for each
  version tag, once the signing keys are added to the repository.

### Added (safer PC control)
- Agents using your PC now recognise buttons that send, pay, delete, install or sign in **in over 20
  languages**, by the developer's own name for the button too, and ask before pressing a button they can't
  read, such as an icon.
- **Settings → Agents on this PC**: have every step ask first, or choose the only apps agents may use.

### Added (push, pull and fetch)
- Studio's **Source control** shows how far your branch is ahead of or behind the remote, and can check for
  new commits, pull, and push. If both sides have new commits it merges them, and undoes the merge if it
  conflicts. It never forces a push.

### Added (agents side by side)
- Studio's **Agents side by side** gives one task to up to four agents: AI coding tools you have installed,
  or any chat model. Each works in its own copy of the project, on its own branch. Compare their changes,
  merge the one you like and discard the rest.
- Models can run your test command in their copy and get two tries to fix what fails, if you turn that on.

### Added (backup and restore)
- **Settings → Backup**: an encrypted backup of your chats, projects, agents, skills, memories, workflows
  and model aliases, every day or when you press **Back up now**. Each one is read back and checked.
- **Restore** shows what is in a backup first, then adds what is missing. Nothing made since is removed, and
  restored workflows stay off until you turn them on.

### Added (password change and recovery codes)
- **Settings → Account**: change your password, which signs out your other devices, and make ten
  single-use recovery codes. **Forgot your password?** on the sign-in window uses one to set a new password.

### Added (PDF and office files)
- Attach **PDF, Word, Excel, PowerPoint, OpenDocument and EPUB** files in Chat and in projects, and find
  them in Knowledge folders. They are read on this PC. Scanned pages have no text to read, and it says so.

### Added (phone access from anywhere)
- **Settings → Sync → Phone access from anywhere**: turn on a free Cloudflare tunnel and scan a QR code to
  use PexVeth's companion on your phone away from home, without Tailscale or opening your router.
- Everything is encrypted between your phone and PC with a key in the QR code; Cloudflare can't read it.
  Only chats, synced devices and coding hand-off are reachable from the phone.
- Optionally let other services start your workflows' webhooks through the same address.
- Needs Cloudflare's cloudflared program; the panel shows how to install it.

### Added (knowledge)
- **Knowledge**: one search over your chats, projects, agent notes, memories, folders on your PC and,
  if you like, your inbox. Matching words are highlighted; click a chat to open it.
- **Answer** writes an answer from what was found, with [1], [2] links to each source.
- Add folders of notes, documents or code. They're read on this PC and kept up to date when you press
  refresh. Search them by meaning with a model on this PC, or an online one after you agree to send it
  the files.
- Settings moved to Ctrl+0 (Ctrl+, still works); Workflows and Knowledge are Ctrl+6 and Ctrl+7.

### Added (Studio review and fix)
- **Source control → Review and fix**: review your uncommitted changes with AI before committing, run the
  project's tests (the command is found for you and can be changed), get a fix you apply with one click
  and can undo, run the tests again, and have the commit message written for you.

### Added (workflows)
- **Workflows**: build automations on a canvas, in the spirit of n8n. Start them by hand, on a schedule,
  from a secret webhook address, or when new email arrives. Steps can ask AI or one of your agents, call
  any web address, branch on a condition, shape data, wait, read your inbox, send email and post to chat.
- Templates: morning inbox digest, website watcher, email triage, webhook to AI.
- Every run is kept step by step with its results. Runs that need you (Ask me first, or an email to
  someone not pre-approved) wait in Runs until you approve.

### Added (local models)
- **Settings → Local models** shows this PC's memory and graphics card, and which models fit it.
- Download suggested models (or any from the Ollama library) with live progress, stop a download, remove
  a model, **Test speed** to measure answers a second on this PC, and **Use in chat** to switch to it.
- If Ollama isn't installed, it shows the official download and the one-line install command.

### Added (storage)
- **Settings → Storage** shows how much space PexVeth's database takes on this PC and what uses it:
  chats, images, agents, projects, search by meaning, memories, the API request log and the activity log.
- **Compact now** gives the space left by deleted chats and projects back to Windows, and says how much.
- **Clear old activity** removes activity-log entries older than 30 days, 90 days or a year, after asking.

### Added (working in the background)
- **Settings → Background**: keep schedules, reminders and your desktop agent going when you close the
  window, with an icon next to the clock to open or quit PexVeth. It can also start quietly with Windows.
  Both are off until you turn them on.
- Starting PexVeth twice now shows the one already running.

### Added (sync between PCs)
- **Settings → Sync** keeps chats, projects, agents and skills the same on all your PCs, through a folder
  OneDrive, Dropbox or Google Drive already copies between them. Everything is encrypted with your
  passphrase first. Keys, sign-ins, MCP servers, email accounts and schedules stay on each PC.

### Added (search by meaning)
- A project can **search its files by meaning**: pick an embedding model in the project, such as
  Ollama's free nomic-embed-text on this PC, and questions find the right part of a file even in other
  words. Keyword matching still counts, and still works alone if the model is unavailable.

### Added (research with citations)
- Turn on **Research** in Chat and each message is searched on the web, up to six pages are read, and
  the answer cites them as [1], [2] linked to a list of sources kept with the answer.
- It uses Brave Search or Tavily with your own key (Settings → Providers), or Wikipedia without one.

### Added (email and calendar)
- **Integrations → Email and calendar**: connect Gmail, iCloud, Yahoo, Zoho or any provider with IMAP,
  using an app password, and calendars by their private iCal address.
- Give an agent the **Email** tool to search and read your inbox and write replies. You see each email in
  full and it is sent only when you press **Send**. Reading never marks mail as read.
- Give an agent the **Calendar** tool to answer questions about your events, repeating ones included.

### Added (agents that see)
- An agent using your PC can ask for a **picture of the window** it works in, for apps that list no
  buttons, and click a spot in it. This needs a model that reads images. PexVeth asks before the first
  picture of each window and before every such click, takes none while a password field is showing, and
  never stores them.

### Added (online MCP servers and keys)
- Add MCP servers that live **online**, not only programs on this PC.
- Save the **keys** a server needs. They are encrypted with a key kept in Windows Credential Manager,
  given only to that server, and never shown again. Changing a server's address forgets its keys.

### Added (real terminals and AI coding tools)
- Studio has real terminals: full-screen programs, colours, arrow keys, several tabs. The **Commands** tab
  keeps the simple runner that the assistant uses.
- Start **Claude Code, Codex, Gemini, Antigravity, OpenCode, Cursor** or **Aider** in your project from the
  terminal panel, if they are installed. **Agents → Studio activity** lists what is running and can stop it.

### Added (commit history)
- Studio's Source control panel shows the branch's **History**: every commit with its changes, and the
  history of just the open file, followed through renames.

### Added (chat folders)
- File chats in folders from the chat list: **Move to folder**, then type a new name or pick one. Folders
  can be renamed, merged and removed; removing one keeps its chats.

### Added (API embeddings)
- `POST /openai/v1/embeddings` turns text into vectors for search by meaning, with any embedding model
  your providers offer. Key limits, budgets and usage apply as they do for chat.

### Added (agents on the move, and ten new powers)
- **Characters move about.** All your agents live in a playground in Agents: they walk, hop, dance,
  nap and greet each other, and you can pick them up and throw them. Yours also lives above the
  message box in its chat. On the desktop it walks the taskbar, climbs the side of the screen, jumps
  off, falls when you drop it, and watches your pointer.
- **Teamwork**: an agent can ask your other agents for help. Try the new **Team Lead** template.
- **Notebook**: an agent keeps plans, lists and drafts between chats. Read, download or delete them
  in its settings.
- **Reminders**: "remind me in 20 minutes". The agent's character comes out and tells you.
- **Wikipedia** and **Weather**: look-ups with no key and no cost.
- **Ask from the desktop**: the character opens a small box for a question and shows the answer.
- **Ctrl+Alt+P** calls your last agent from any app.
- **Change an agent in your own words**: "make it funnier". You review it, and can undo.
- **Share and copy agents**: save one as a file, open a shared one, or copy one. Memories, notes and
  schedules stay private, and a shared agent never arrives with access to your PC.
- **Longer tasks**: an agent may use its tools 16 times for one message, up from 6. **Run now** starts
  a scheduled job straight away.

### Added (agents that use your PC, voice, animated characters)
- **This computer**: give an agent this tool and it can open apps, click and type for you. Windows
  asks for permission first, it lasts at most 10 minutes, and **Esc stops it anywhere**. It asks
  again before sending, buying, deleting and similar. It can't use password fields, terminals, code
  editors, password managers or Windows settings. Start with the new **PC Helper** template.
- **Living agents**: every agent is now an animated character that blinks, looks around, listens,
  thinks, talks and works. Let one out on the desktop and it strolls along your taskbar, and walks to
  whatever it is about to click.
- **Voice**: press the microphone, speak, and hear the answer. Keep talking, or stay quiet to finish.
  Your recording goes to Groq with your own key, and answers use a voice already in Windows.

### Fixed
- Tool results are matched to the right call when a provider reuses the same call id every turn.
  Before, a second approval in the same chat could be treated as already answered.

### Added (personal agents)
- **Agents → My agents**: describe an agent in one sentence and a model drafts it for you to review,
  start from one of six templates, or write your own. Each has a name, look, personality, model,
  conversation starters and only the tools you allow.
- **Memory**: agents can remember lasting facts about you between chats. You can see and delete
  everything they remember.
- **Schedules**: an agent can work hourly to weekly while PexVeth is open and save each result as a
  chat. Scheduled runs never use paid models, and wait for you when a tool needs approval.
- Agents appear in Chat with their avatar, and in Ctrl+K as "Chat with …".

### Added (MCP servers)
- **Extensions → MCP servers**: add a local Model Context Protocol server (a program and its
  arguments). **Test** starts it and lists its tools, and you can turn it on or off, edit it or
  remove it.
- Tools from enabled servers appear in Chat's agent mode as "server · tool". PexVeth asks before
  **every** call. A server gets none of PexVeth's keys or secrets and can't ask PexVeth to run a
  model or read files. It starts when needed and stops after 10 idle minutes.
- This works only in the desktop app: a shared PexVeth server never starts programs.

### Changed (light theme and accessibility)
- Muted text, accent text and warnings were darkened in the light theme, and muted text was
  lightened in the dark theme, so all text meets WCAG AA contrast on every surface. A test now
  checks this from the design tokens.
- Accent-coloured text uses the readable accent shade, so it no longer appears as pale lime on
  white in the light theme.
- Keyboard and screen reader: a "Skip to workspace" link, the workspace region is named and
  announced when it changes, and dialogs keep focus inside themselves, focus their first control
  and give focus back when closed.

### Added (model browser)
- **Model browser** (from the model picker or Ctrl+K → Browse models): search every model PexVeth
  can reach, filter by local, free or paid and by capability, and sort by context size or price.
  Prices are the providers' published rates; unknown values are shown as unknown.
- Pick a model for Chat from the browser, or copy its id for API requests. Paid models stay
  unselectable until you turn on "Allow paid models".

### Added (multi-file assistant)
- Studio's assistant now sees **every open file**, not just the active one: the active file comes
  first, then the others, within a size budget. The composer shows which files are included and
  which were left out.
- Replies that change several files show a **change set**. Apply all applies them in order and
  stops at the first one that fails, so that one can be fixed and retried. Discard all and Undo all
  work the same way, and undo goes newest first. Every file is still conflict-checked and can be
  undone one by one.

### Added (terminal input and cd)
- Studio's terminal: a running command shows an input box. Press Enter to send a line, or Ctrl+Z
  (or **End input**) to close its input. Prompts and simple interactive programs now work.
- `cd` now carries over to later commands, never leaves the project folder, and shows the
  working folder in the terminal header.

### Added (Git staging and branches)
- Studio's source control now separates **Staged** and **Changes**. Stage or unstage single files or
  everything at once, and commit only what's staged (with nothing staged, Commit all works as before).
- **Branch switcher**: list branches, switch, or create a new branch and switch to it. If Git refuses
  (for example, uncommitted changes would be overwritten), its message is shown and nothing is touched.

### Added (skill files, palette actions)
- **Export and import skills** from Extensions → Skills as a small JSON file. Only names,
  descriptions and templates are included. Imports show what will happen first and never overwrite:
  exact copies are skipped and different skills with a taken name get a new name.
- **Command palette (Ctrl+K) actions**: start a new chat, jump to any chat by title, run a skill,
  turn agent tools on or off, open a settings page, and copy the API base URL.

### Added (spending limits)
- **Monthly budgets per API key**: set a dollar limit when creating a key or later from its row.
  Each request's cost comes from the tokens the provider reported and the model's published price;
  once the month's spend reaches the budget, the key gets a 429 `budget_exceeded` error.
- The API page shows each key's spend this month against its budget, and the Usage panel shows the
  known cost. Requests whose cost can't be known are counted separately, never estimated.

### Added (model aliases)
- **Model aliases** for the API: name a chain of models (e.g. `pexveth/fast`) and PexVeth tries them
  in order, skipping any that are down or not allowed for the key.

### Added (images, branching)
- **Images in Chat**: paste or attach up to 4 images; vision models read them, others are refused clearly.
- **Branch** any answer into a new chat to try another direction without losing the original.

### Added (project files)
- **Files and notes in Projects**: add text and code files or notes; chats in the project
  automatically use the most relevant parts, and say which files they used.

### Added (model comparison)
- **Compare** in Chat: one prompt on 2–4 models side by side, with first-token time, total time,
  tokens and speed; keep the best answer as a new chat.

### Added (agent tools)
- **Tools in Chat**: turn on Tools and the assistant can search your chats, calculate, check the
  time and read your projects; fetching a web page asks for your approval first.

### Fixed
- Regenerate sent an empty message that the server rejected.

### Added (M8 round)
- **Tool calling in the API**: OpenAI-style `tools` and `tool_calls`, plain and streaming.
- **Edit and resend** any earlier message in Chat.
- **Settings → Updates** (checks GitHub releases) and **Settings → Keyboard shortcuts**.

### Added (M7, UI pass)
- **Projects**: group chats with shared instructions; start or move chats into a project.
- **Skills** (Extensions): reusable prompts with fill-in fields, starter library, use from Chat.
- **Integrations**: live connection status for providers, local runtimes, the API and the engine.
- **Chat export**: copy or download a conversation as Markdown.
- Larger, full-width interface: 15 px base type, labelled navigation, card layouts, blurred dialogs.

### Fixed
- The desktop engine is now shut down gracefully, so its database cannot be left damaged.
- Loading spinners were invisible; dialog backdrops only covered part of the page.

## [Unreleased]: Milestones 1–6

### Added
- **Installable app with its own engine** (D-011): the backend, Node.js and PGlite ship inside the app and
  start automatically on 127.0.0.1; secrets are generated on first run and kept in Windows Credential Manager.
- **Provider keys in Settings → Providers**, stored in Credential Manager and write-only from the UI.
- **Accounts**: register, sign in, sessions per device, sign-out of other devices, rate limiting, audit log.
- **Model providers**: Groq, OpenRouter, NVIDIA NIM, Cloudflare Workers AI, Ollama, LM Studio, any
  OpenAI-compatible endpoint; free/local/paid labels; retries, circuit breakers, fallback that never
  picks a paid model without consent.
- **Chat**: saved conversations, streaming with visible model, stop/regenerate, rename/pin/delete,
  search across titles and messages, text and code file attachments.
- **API**: OpenAI-compatible gateway, API keys shown once, model allow-lists, paid opt-in, usage.
- **Studio** (D-012): open folders, file explorer, CodeMirror editor with brand syntax colours, quick open,
  search in files, Git status/diff/commit, terminal panel, atomic saves with conflict detection, Recycle
  Bin deletes, per-folder command trust confirmed in a native dialog.
- **Studio assistant and Agents view** (D-013): Ask and Agent modes; proposed edits reviewed as diffs and
  applied with a click, commands run with a click, undo for applied edits.

### Fixed
- Chat answers were saved after the stream closed, so an immediate refresh could miss them.
- A streaming user message could appear twice.
- Studio listed files before folders, and treated `/x` as a workspace path instead of refusing it.

## Milestone 0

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
