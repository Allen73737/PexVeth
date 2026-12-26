//! IPC commands exposed to the WebView. Keep this surface minimal and validate every argument.
//! TypeScript mirrors live in `src/services/native.ts`.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use base64::Engine as _;
use tauri_plugin_global_shortcut::GlobalShortcutExt;

use crate::background::{self, Background};
use crate::companion::{self, Companion, Look};
use crate::computer::{self, Action, Computer, ComputerError, GRANT_MINUTES};
use crate::computer_rules::Limits;
use crate::credentials::{self, CredentialError, PROVIDER_FIELDS};
use crate::engine::{Engine, EngineError, EngineStatus};
use crate::git_sync::{self, GitRemote, Worktree};
use crate::logs::Logs;
use crate::local_db::{DbError, LocalDb, StudioCheckpoint};
use crate::lsp::{self, LanguageServers};
use crate::pty::{self, Terminals};
use crate::runner::{self, GitStatus, Runner, RunnerError};
use crate::workspace::{self, DirEntry, FileContent, SearchMatch, WorkspaceError, WorkspaceRoot};

pub struct AppState {
    pub db: Mutex<LocalDb>,
    pub engine: Engine,
    pub runner: Runner,
    pub terminals: Terminals,
    pub languages: LanguageServers,
}

/// Settings under this prefix are written only by Rust (workspace grants, trust).
const RESERVED_SETTING_PREFIX: &str = "runtime.";

/// Serialized to the frontend as `{ code, message }`. Never includes paths or secrets.
#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
}

impl From<DbError> for CommandError {
    fn from(err: DbError) -> Self {
        let code = match err {
            DbError::InvalidKey(_) | DbError::ValueTooLarge(_) | DbError::Json(_) => "invalid_argument",
            DbError::Sqlite(_) | DbError::Io(_) => "storage_error",
        };
        Self { code, message: err.to_string() }
    }
}

impl From<CredentialError> for CommandError {
    fn from(err: CredentialError) -> Self {
        let code = match err {
            CredentialError::NotAllowed | CredentialError::TooLarge => "invalid_argument",
            CredentialError::Store(_) => "credential_store_error",
        };
        Self { code, message: err.to_string() }
    }
}

impl From<EngineError> for CommandError {
    fn from(err: EngineError) -> Self {
        match err {
            EngineError::Credential(e) => e.into(),
            other => Self { code: "engine_error", message: other.to_string() },
        }
    }
}

impl From<WorkspaceError> for CommandError {
    fn from(err: WorkspaceError) -> Self {
        let code = match err {
            WorkspaceError::NotGranted | WorkspaceError::OutsideRoot | WorkspaceError::NotTrusted => "forbidden",
            WorkspaceError::NotFound(_) => "not_found",
            WorkspaceError::AlreadyExists(_) | WorkspaceError::Conflict => "conflict",
            WorkspaceError::TooLarge => "too_large",
            WorkspaceError::Io(_) | WorkspaceError::Storage(_) => "io_error",
        };
        Self { code, message: err.to_string() }
    }
}

impl From<RunnerError> for CommandError {
    fn from(err: RunnerError) -> Self {
        let code = match err {
            RunnerError::InvalidCommand => "invalid_argument",
            RunnerError::TooMany => "busy",
            RunnerError::GitMissing => "git_missing",
            RunnerError::Spawn(_) | RunnerError::Git(_) => "process_error",
            RunnerError::NoInput => "conflict",
            RunnerError::InputTooLong => "invalid_argument",
        };
        Self { code, message: err.to_string() }
    }
}

fn invalid(message: &str) -> CommandError {
    CommandError { code: "invalid_argument", message: message.into() }
}

fn internal(message: &str) -> CommandError {
    CommandError { code: "internal_error", message: message.into() }
}

/// Run blocking work (disk, processes, dialogs) off the main thread so the window stays responsive.
async fn blocking<T, F>(app: AppHandle, f: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(&AppState) -> Result<T, CommandError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<AppState>()))
        .await
        .map_err(|_| internal("background task was interrupted"))?
}

fn db_lock(state: &AppState) -> Result<std::sync::MutexGuard<'_, LocalDb>, CommandError> {
    state.db.lock().map_err(|_| internal("local database lock poisoned"))
}

fn lock<'a>(state: &'a State<'_, AppState>) -> Result<std::sync::MutexGuard<'a, LocalDb>, CommandError> {
    state.db.lock().map_err(|_| CommandError {
        code: "internal_error",
        message: "local database lock poisoned".into(),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    tauri_version: &'static str,
    os: &'static str,
    arch: &'static str,
    local_db_schema_version: i64,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> Result<AppInfo, CommandError> {
    let local_db_schema_version = lock(&state)?.schema_version()?;
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        tauri_version: tauri::VERSION,
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        local_db_schema_version,
    })
}

#[tauri::command]
pub fn get_setting(state: State<'_, AppState>, key: String) -> Result<Option<serde_json::Value>, CommandError> {
    reject_reserved(&key)?;
    Ok(lock(&state)?.get_setting(&key)?)
}

#[tauri::command]
pub fn set_setting(state: State<'_, AppState>, key: String, value: serde_json::Value) -> Result<(), CommandError> {
    reject_reserved(&key)?;
    Ok(lock(&state)?.set_setting(&key, &value)?)
}

#[tauri::command]
pub fn studio_checkpoints_list(state: State<'_, AppState>) -> Result<Vec<StudioCheckpoint>, CommandError> {
    Ok(lock(&state)?.list_checkpoints(200)?)
}

#[tauri::command]
pub fn studio_checkpoint_save(state: State<'_, AppState>, checkpoint: StudioCheckpoint) -> Result<(), CommandError> {
    if checkpoint.id.is_empty() || checkpoint.id.len() > 128 {
        return Err(invalid("invalid checkpoint id"));
    }
    Ok(lock(&state)?.save_checkpoint(&checkpoint)?)
}

#[tauri::command]
pub fn studio_checkpoint_status(state: State<'_, AppState>, id: String, status: String) -> Result<(), CommandError> {
    if !matches!(status.as_str(), "applied" | "undone" | "ran" | "failed") {
        return Err(invalid("invalid checkpoint status"));
    }
    Ok(lock(&state)?.set_checkpoint_status(&id, &status)?)
}

fn reject_reserved(key: &str) -> Result<(), CommandError> {
    if key.starts_with(RESERVED_SETTING_PREFIX) {
        return Err(invalid("this setting is managed by the app"));
    }
    Ok(())
}

#[tauri::command]
pub fn background_get(app: AppHandle) -> Background {
    background::load(&app)
}

#[tauri::command]
pub fn background_set(app: AppHandle, wanted: Background) -> Result<Background, CommandError> {
    background::save(&app, wanted).map_err(|message| CommandError { code: "internal_error", message })
}

// Credential commands. Values are secrets: never log them or include them in errors.

#[tauri::command]
pub fn credential_get(key: String) -> Result<Option<String>, CommandError> {
    Ok(credentials::get(&key)?)
}

#[tauri::command]
pub fn credential_set(key: String, value: String) -> Result<(), CommandError> {
    Ok(credentials::set(&key, &value)?)
}

#[tauri::command]
pub fn credential_delete(key: String) -> Result<(), CommandError> {
    Ok(credentials::delete(&key)?)
}

// Local engine.

#[tauri::command]
pub fn engine_status(state: State<'_, AppState>) -> EngineStatus {
    state.engine.status()
}

/// Restart so the engine picks up changed provider settings. Blocking work runs off the UI thread.
#[tauri::command]
pub async fn engine_restart(app: AppHandle) -> Result<EngineStatus, CommandError> {
    blocking(app, |state| Ok(state.engine.restart())).await
}

// Provider settings. Write-only from the WebView: it can learn whether a field is set, never its value.

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderFieldStatus {
    field: &'static str,
    configured: bool,
}

#[tauri::command]
pub fn provider_keys_status() -> Result<Vec<ProviderFieldStatus>, CommandError> {
    PROVIDER_FIELDS
        .iter()
        .map(|(field, _)| {
            let configured = credentials::runtime_get(&credentials::provider_key_name(field)?)?.is_some();
            Ok(ProviderFieldStatus { field, configured })
        })
        .collect()
}

#[tauri::command]
pub fn provider_key_set(field: String, value: String) -> Result<(), CommandError> {
    let name = credentials::provider_key_name(&field)?;
    let value = validate_provider_value(&field, &value)?;
    Ok(credentials::runtime_set(&name, value)?)
}

#[tauri::command]
pub fn provider_key_delete(field: String) -> Result<(), CommandError> {
    Ok(credentials::runtime_delete(&credentials::provider_key_name(&field)?)?)
}

fn validate_provider_value<'a>(field: &str, value: &'a str) -> Result<&'a str, CommandError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(invalid("value is empty"));
    }
    if value.chars().any(|c| c.is_control() || c.is_whitespace()) && field != "custom_name" {
        return Err(invalid("value must not contain spaces or control characters"));
    }
    if value.chars().any(char::is_control) {
        return Err(invalid("value must not contain control characters"));
    }
    if field == "custom_base_url" && !(value.starts_with("https://") || value.starts_with("http://")) {
        return Err(invalid("base URL must start with http:// or https://"));
    }
    if field == "custom_name" && value.chars().count() > 40 {
        return Err(invalid("name must be 40 characters or fewer"));
    }
    Ok(value)
}

// Studio workspaces. Every path is relative to a folder the user picked (workspace.rs).

#[tauri::command]
pub async fn workspace_pick(app: AppHandle) -> Result<Option<WorkspaceRoot>, CommandError> {
    blocking(app, |state| {
        let Some(folder) = rfd::FileDialog::new().set_title("Open folder in PexVeth Studio").pick_folder() else {
            return Ok(None);
        };
        Ok(Some(workspace::grant(&*db_lock(state)?, &folder)?))
    })
    .await
}

/// A folder chosen in the native dialog, for sync. Nothing is granted: the engine only writes its own files there.
#[tauri::command]
pub async fn folder_pick(app: AppHandle) -> Result<Option<String>, CommandError> {
    blocking(app, |_| Ok(rfd::FileDialog::new().set_title("Choose a folder your PCs share").pick_folder().map(|p| p.display().to_string()))).await
}

#[tauri::command]
pub fn workspace_recent(state: State<'_, AppState>) -> Result<Vec<WorkspaceRoot>, CommandError> {
    Ok(workspace::recent(&*lock(&state)?)?)
}

#[tauri::command]
pub fn workspace_forget(state: State<'_, AppState>, root: String) -> Result<(), CommandError> {
    Ok(workspace::forget(&*lock(&state)?, &root)?)
}

/// Ask, in a native dialog the page cannot draw or click, whether commands may run in `root`.
#[tauri::command]
pub async fn workspace_trust(app: AppHandle, root: String) -> Result<bool, CommandError> {
    blocking(app, move |state| {
        workspace::granted_root(&*db_lock(state)?, &root)?;
        let answer = rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Warning)
            .set_title("Allow commands in this folder?")
            .set_description(format!(
                "PexVeth Studio wants to run commands (terminal, Git, build tools) in:\n\n{root}\n\nOnly allow this for folders you trust. Commands suggested by an AI assistant will still ask you before they run."
            ))
            .set_buttons(rfd::MessageButtons::YesNo)
            .show();
        let trusted = matches!(answer, rfd::MessageDialogResult::Yes);
        if trusted {
            workspace::set_trusted(&*db_lock(state)?, &root, true)?;
        }
        Ok(trusted)
    })
    .await
}

#[tauri::command]
pub fn workspace_untrust(state: State<'_, AppState>, root: String) -> Result<(), CommandError> {
    Ok(workspace::set_trusted(&*lock(&state)?, &root, false)?)
}

#[tauri::command]
pub async fn fs_list(app: AppHandle, root: String, dir: String) -> Result<Vec<DirEntry>, CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::list(&base, &dir)?)
    })
    .await
}

#[tauri::command]
pub async fn fs_read(app: AppHandle, root: String, path: String) -> Result<FileContent, CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::read(&base, &path)?)
    })
    .await
}

#[tauri::command]
pub async fn fs_write(
    app: AppHandle,
    root: String,
    path: String,
    content: String,
    expected_modified_ms: Option<u64>,
) -> Result<u64, CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::write(&base, &path, &content, expected_modified_ms)?)
    })
    .await
}

#[tauri::command]
pub async fn fs_create(app: AppHandle, root: String, path: String, dir: bool) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::create(&base, &path, dir)?)
    })
    .await
}

#[tauri::command]
pub async fn fs_rename(app: AppHandle, root: String, from: String, to: String) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::rename(&base, &from, &to)?)
    })
    .await
}

#[tauri::command]
pub async fn fs_trash(app: AppHandle, root: String, path: String) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::trash(&base, &path)?)
    })
    .await
}

#[tauri::command]
pub async fn fs_index(app: AppHandle, root: String) -> Result<Vec<String>, CommandError> {
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::index(&base))
    })
    .await
}

#[tauri::command]
pub async fn fs_search(app: AppHandle, root: String, query: String) -> Result<Vec<SearchMatch>, CommandError> {
    if query.chars().count() > 200 {
        return Err(invalid("search text is too long"));
    }
    blocking(app, move |state| {
        let base = workspace::granted_root(&*db_lock(state)?, &root)?;
        Ok(workspace::search(&base, &query, 500))
    })
    .await
}

// Commands and Git: trusted workspaces only (runner.rs).

/// `dir` is a folder inside the workspace (the terminal's `cd`); `interactive` lets the user type
/// input into the command. The assistant's commands are always run at the root without input.
#[tauri::command]
pub fn process_spawn(
    app: AppHandle,
    state: State<'_, AppState>,
    root: String,
    command: String,
    dir: Option<String>,
    interactive: Option<bool>,
) -> Result<u32, CommandError> {
    let root_dir = workspace::trusted_root(&*lock(&state)?, &root)?;
    let cwd = match dir.as_deref().filter(|d| !d.is_empty()) {
        Some(d) => {
            let p = workspace::resolve(&root_dir, d)?;
            if !p.is_dir() {
                return Err(CommandError { code: "not_found", message: "that folder doesn't exist".into() });
            }
            p
        }
        None => root_dir,
    };
    Ok(state.runner.spawn(app, &cwd, &command, interactive.unwrap_or(false))?)
}

#[tauri::command]
pub fn process_write(state: State<'_, AppState>, id: u32, line: String) -> Result<(), CommandError> {
    Ok(state.runner.write_line(id, &line)?)
}

#[tauri::command]
pub fn process_close_input(state: State<'_, AppState>, id: u32) -> bool {
    state.runner.close_input(id)
}

#[tauri::command]
pub fn process_kill(state: State<'_, AppState>, id: u32) -> bool {
    state.runner.kill(id)
}

#[tauri::command]
pub async fn git_status(app: AppHandle, root: String) -> Result<GitStatus, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(runner::git_status(&cwd)?)
    })
    .await
}

#[tauri::command]
pub async fn git_diff(app: AppHandle, root: String, path: String) -> Result<String, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        // Validates that the path stays inside the workspace before Git sees it.
        workspace::resolve(&cwd, &path)?;
        Ok(runner::git_diff(&cwd, &path)?)
    })
    .await
}

#[tauri::command]
pub async fn git_commit(app: AppHandle, root: String, message: String, stage_all: Option<bool>) -> Result<String, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(runner::git_commit(&cwd, &message, stage_all.unwrap_or(true))?)
    })
    .await
}

/// Every path must stay inside the workspace before Git sees it.
fn checked_paths(cwd: &std::path::Path, paths: &[String]) -> Result<(), CommandError> {
    for p in paths {
        workspace::resolve(cwd, p)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn git_stage(app: AppHandle, root: String, paths: Vec<String>) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        checked_paths(&cwd, &paths)?;
        Ok(runner::git_stage(&cwd, &paths)?)
    })
    .await
}

#[tauri::command]
pub async fn git_unstage(app: AppHandle, root: String, paths: Vec<String>) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        checked_paths(&cwd, &paths)?;
        Ok(runner::git_unstage(&cwd, &paths)?)
    })
    .await
}

#[tauri::command]
pub async fn git_branches(app: AppHandle, root: String) -> Result<Vec<runner::GitBranch>, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(runner::git_branches(&cwd)?)
    })
    .await
}

#[tauri::command]
pub async fn git_switch(app: AppHandle, root: String, name: String, create: bool) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(runner::git_switch(&cwd, &name, create)?)
    })
    .await
}

#[tauri::command]
pub async fn git_log(app: AppHandle, root: String, skip: u32, path: Option<String>) -> Result<Vec<runner::GitCommitInfo>, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        if let Some(path) = &path {
            workspace::resolve(&cwd, path)?;
        }
        Ok(runner::git_log(&cwd, skip, path.as_deref())?)
    })
    .await
}

#[tauri::command]
pub async fn git_show(app: AppHandle, root: String, hash: String) -> Result<String, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(runner::git_show(&cwd, &hash)?)
    })
    .await
}

#[tauri::command]
pub async fn git_remote(app: AppHandle, root: String) -> Result<GitRemote, CommandError> {
    in_trusted(app, root, |cwd| Ok(git_sync::git_remote(cwd)?)).await
}

#[tauri::command]
pub async fn git_fetch(app: AppHandle, root: String) -> Result<(), CommandError> {
    in_trusted(app, root, |cwd| Ok(git_sync::git_fetch(cwd)?)).await
}

#[tauri::command]
pub async fn git_pull(app: AppHandle, root: String, merge: bool) -> Result<(), CommandError> {
    in_trusted(app, root, move |cwd| Ok(git_sync::git_pull(cwd, merge)?)).await
}

#[tauri::command]
pub async fn git_push(app: AppHandle, root: String) -> Result<(), CommandError> {
    in_trusted(app, root, |cwd| Ok(git_sync::git_push(cwd)?)).await
}

/// Runs `f` in a trusted folder. The database lock is let go first, so a slow network can't hold up the app.
async fn in_trusted<T: Send + 'static>(app: AppHandle, root: String, f: impl FnOnce(&std::path::Path) -> Result<T, CommandError> + Send + 'static) -> Result<T, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        f(&cwd)
    })
    .await
}

/// A copy of the project for one coding agent. It is as trusted as the folder it was made from.
#[tauri::command]
pub async fn worktree_add(app: AppHandle, root: String, name: String) -> Result<WorkspaceRoot, CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        let path = git_sync::worktree_add(&cwd, &name)?;
        let db = db_lock(state)?;
        let copy = workspace::grant(&db, &path)?;
        workspace::set_trusted(&db, &copy.path, true)?;
        // Granting puts it first in the recent list; the project itself belongs there.
        workspace::grant(&db, &cwd)?;
        Ok(WorkspaceRoot { trusted: true, ..copy })
    })
    .await
}

#[tauri::command]
pub async fn worktree_list(app: AppHandle, root: String) -> Result<Vec<Worktree>, CommandError> {
    in_trusted(app, root, |cwd| Ok(git_sync::worktree_list(cwd)?)).await
}

#[tauri::command]
pub async fn worktree_diff(app: AppHandle, root: String, path: String) -> Result<String, CommandError> {
    in_trusted(app, root, move |cwd| Ok(git_sync::worktree_diff(cwd, &path)?)).await
}

#[tauri::command]
pub async fn worktree_merge(app: AppHandle, root: String, path: String, message: String) -> Result<(), CommandError> {
    in_trusted(app, root, move |cwd| Ok(git_sync::worktree_merge(cwd, &path, &message)?)).await
}

#[tauri::command]
pub async fn worktree_remove(app: AppHandle, root: String, path: String) -> Result<(), CommandError> {
    blocking(app, move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        git_sync::worktree_remove(&cwd, &path)?;
        Ok(workspace::forget(&*db_lock(state)?, &path)?)
    })
    .await
}

// Studio's real terminals (pty.rs).

#[tauri::command]
pub async fn pty_tools(app: AppHandle) -> Result<Vec<pty::Tool>, CommandError> {
    blocking(app, |_| Ok(pty::installed_tools())).await
}

#[tauri::command]
pub async fn pty_open(app: AppHandle, root: String, tool: Option<String>, cols: u16, rows: u16) -> Result<u32, CommandError> {
    blocking(app.clone(), move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(state.terminals.open(app, &cwd, tool.as_deref(), cols, rows)?)
    })
    .await
}

#[tauri::command]
pub async fn pty_write(app: AppHandle, id: u32, data: String) -> Result<(), CommandError> {
    blocking(app, move |state| Ok(state.terminals.write(id, &data)?)).await
}

#[tauri::command]
pub fn pty_resize(state: State<'_, AppState>, id: u32, cols: u16, rows: u16) {
    state.terminals.resize(id, cols, rows);
}

#[tauri::command]
pub async fn pty_close(app: AppHandle, id: u32) -> Result<(), CommandError> {
    blocking(app, move |state| {
        state.terminals.close(id);
        Ok(())
    })
    .await
}

/// The page starts with none, so any left from before a reload are ended.
#[tauri::command]
pub async fn pty_close_all(app: AppHandle) -> Result<(), CommandError> {
    blocking(app, |state| {
        state.terminals.close_all();
        Ok(())
    })
    .await
}

// Code intelligence (lsp.rs).

#[tauri::command]
pub async fn lsp_installed(app: AppHandle, root: String) -> Result<Vec<&'static str>, CommandError> {
    blocking(app, move |state| Ok(lsp::installed(&workspace::trusted_root(&*db_lock(state)?, &root)?))).await
}

#[tauri::command]
pub async fn lsp_start(app: AppHandle, root: String, server: String) -> Result<u32, CommandError> {
    blocking(app.clone(), move |state| {
        let cwd = workspace::trusted_root(&*db_lock(state)?, &root)?;
        Ok(state.languages.start(app, &cwd, &server)?)
    })
    .await
}

#[tauri::command]
pub async fn lsp_send(app: AppHandle, id: u32, message: String) -> Result<(), CommandError> {
    blocking(app, move |state| Ok(state.languages.send(id, &message)?)).await
}

#[tauri::command]
pub async fn lsp_stop(app: AppHandle, id: u32) -> Result<(), CommandError> {
    blocking(app, move |state| {
        state.languages.stop(id);
        Ok(())
    })
    .await
}

/// The page starts with none, so any left from before a reload are ended.
#[tauri::command]
pub async fn lsp_stop_all(app: AppHandle) -> Result<(), CommandError> {
    blocking(app, |state| {
        state.languages.stop_all();
        Ok(())
    })
    .await
}

// Personal agents on the desktop (computer.rs, companion.rs).

impl From<ComputerError> for CommandError {
    fn from(err: ComputerError) -> Self {
        let code = match err {
            ComputerError::Stopped => "stopped",
            ComputerError::Refused(_) => "forbidden",
            ComputerError::Failed(_) => "computer_error",
        };
        Self { code, message: err.to_string() }
    }
}

fn ask(title: &str, text: String) -> bool {
    let answer = rfd::MessageDialog::new().set_level(rfd::MessageLevel::Warning).set_title(title).set_description(text).set_buttons(rfd::MessageButtons::YesNo).show();
    matches!(answer, rfd::MessageDialogResult::Yes)
}

/// An agent's name as it may appear in a native dialog.
fn agent_name(app: &AppHandle) -> String {
    let name: String = app.state::<Companion>().look().name().chars().filter(|c| !c.is_control()).take(40).collect();
    if name.trim().is_empty() { "Your agent".into() } else { name }
}

pub fn confirm_action(app: &AppHandle, what: &str) -> bool {
    ask("Allow this step?", format!("{} wants to {what}.\n\nOnly choose Yes if you expected this.", agent_name(app)))
}

/// Shows the agent on the desktop and asks, in a native dialog, whether it may use the PC.
#[tauri::command]
pub async fn computer_grant(app: AppHandle, look: Look, limits: Limits) -> Result<bool, CommandError> {
    companion::show(&app, look).map_err(|e| internal(&e.to_string()))?;
    blocking(app.clone(), move |_| {
        let computer = app.state::<Computer>();
        if computer.active() {
            return Ok(true);
        }
        let name = agent_name(&app);
        let apps = match &limits.only {
            Some(list) if list.is_empty() => "\n\nIt can use no app until you say yes to opening one.".to_string(),
            Some(list) => format!("\n\nIt can use only these apps, and asks before opening another: {}.", list.iter().take(12).map(|a| a.chars().filter(|c| !c.is_control()).take(40).collect::<String>()).collect::<Vec<_>>().join(", ")),
            None => String::new(),
        };
        let steps = if limits.ask_every_step { "It asks before every step." } else { "It asks before sending, buying or deleting." };
        let ok = ask(
            "Let this agent use your computer?",
            format!(
                "{name} wants to open apps, click and type on this PC for up to {GRANT_MINUTES} minutes.\n\n\
                 The text in the window it works in is sent to the AI model it uses. It asks before sending a picture.\n\n\
                 Press Esc at any time to stop it. {steps} It can't use password fields, terminals, code editors or Windows settings.{apps}"
            ),
        );
        if ok {
            companion::click_through(&app, true);
            let ended = app.clone();
            computer.allow(limits, move || {
                companion::click_through(&ended, false);
                let _ = ended.emit_to("main", "computer-ended", ());
            });
        }
        Ok(ok)
    })
    .await
}

#[tauri::command]
pub fn computer_stop(computer: State<'_, Computer>) {
    computer.stop();
}

#[derive(Serialize)]
pub struct OpenApp {
    exe: String,
    title: String,
}

/// Programs with a window open, so the user can choose which ones agents may use.
#[tauri::command]
pub async fn computer_apps(app: AppHandle) -> Result<Vec<OpenApp>, CommandError> {
    blocking(app, |_| Ok(computer::open_apps().into_iter().map(|(exe, title)| OpenApp { exe, title }).collect())).await
}

#[tauri::command]
pub async fn computer_act(app: AppHandle, action: Action) -> Result<ComputerResult, CommandError> {
    blocking(app.clone(), move |_| {
        let done = app.state::<Computer>().act(action)?;
        let picture = done.picture.map(|png| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png)));
        Ok(ComputerResult { text: done.text, picture })
    })
    .await
}

#[derive(Serialize)]
pub struct ComputerResult {
    text: String,
    /// A data: URL.
    picture: Option<String>,
}

#[tauri::command]
pub async fn companion_show(app: AppHandle, look: Look) -> Result<(), CommandError> {
    companion::show(&app, look).map_err(|e| internal(&e.to_string()))
}

#[tauri::command]
pub fn companion_hide(app: AppHandle) {
    companion::hide(&app);
    let _ = app.emit_to("main", "companion-hidden", ());
}

#[tauri::command]
pub fn companion_state(companion: State<'_, Companion>) -> Look {
    companion.look()
}

/// Calls the agent from any app.
pub const COMPANION_SHORTCUT: &str = "Ctrl+Alt+P";

/// The shortcut, or None if another app already uses it.
#[tauri::command]
pub fn companion_shortcut(app: AppHandle) -> Option<&'static str> {
    app.global_shortcut().is_registered(COMPANION_SHORTCUT).then_some(COMPANION_SHORTCUT)
}

/// Opens or closes the companion's question box.
#[tauri::command]
pub async fn companion_panel(app: AppHandle, open: bool) -> Result<(), CommandError> {
    companion::panel(&app, open).map_err(|e| internal(&e.to_string()))
}

/// Passes a question typed into the companion to PexVeth, which sends it as a chat message.
#[tauri::command]
pub fn companion_ask(app: AppHandle, text: String) -> Result<(), CommandError> {
    let text: String = text.trim().chars().take(4_000).collect();
    if text.is_empty() {
        return Ok(());
    }
    app.emit_to("main", "companion-ask", text).map_err(|e| internal(&e.to_string()))
}

#[tauri::command]
pub fn companion_open_main(app: AppHandle) {
    background::show_main(&app);
}

// Updates.

/** Releases are published here; nothing else may be opened by this command. */
const RELEASES_URL: &str = "https://github.com/Allen73737/PexVeth/releases";

/// The URL if it is this project's GitHub releases page (or a page under it) and plainly formed.
fn release_url(url: &str) -> Option<&str> {
    if url == ISSUE_URL {
        return Some(url);
    }
    let rest = url.strip_prefix(RELEASES_URL)?;
    let ok = (rest.is_empty() || rest.starts_with('/'))
        && !rest.contains("..")
        && rest.len() <= 200
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || "/._-".contains(c));
    ok.then_some(url)
}

/// Where a problem report can be posted by hand.
const ISSUE_URL: &str = "https://github.com/Allen73737/PexVeth/issues/new";

/// What the user sees in Settings → Diagnostics.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogView {
    app: String,
    engine: String,
    /// The last run ended without closing properly.
    crashed: bool,
}

/// The page's own errors, kept on this PC.
#[tauri::command]
pub fn log_write(logs: State<'_, Logs>, level: String, message: String) {
    logs.write(&level, &message);
}

#[tauri::command]
pub fn logs_read(logs: State<'_, Logs>) -> Result<LogView, CommandError> {
    let tail = |name| logs.tail(name).map_err(|e| internal(&e.to_string()));
    Ok(LogView { app: tail("app")?, engine: tail("engine")?, crashed: logs.crashed })
}

#[tauri::command]
pub fn logs_open_folder(logs: State<'_, Logs>) -> Result<(), CommandError> {
    let program = if cfg!(windows) { "explorer.exe" } else { "xdg-open" };
    std::process::Command::new(program).arg(logs.dir()).spawn().map(|_| ()).map_err(|e| internal(&e.to_string()))
}

/// Open a PexVeth release page in the user's default browser.
#[tauri::command]
pub fn open_release_page(url: String) -> Result<(), CommandError> {
    let url = release_url(&url).ok_or_else(|| invalid("only PexVeth release pages can be opened"))?;
    #[cfg(windows)]
    {
        // explorer.exe hands a URL to the default browser; no shell is involved.
        std::process::Command::new("explorer.exe")
            .arg(url)
            .spawn()
            .map_err(|e| CommandError { code: "process_error", message: e.to_string() })?;
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| CommandError { code: "process_error", message: e.to_string() })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_provider_value;

    #[test]
    fn only_project_release_pages_can_be_opened() {
        use super::release_url;
        assert!(release_url("https://github.com/Allen73737/PexVeth/releases").is_some());
        assert!(release_url("https://github.com/Allen73737/PexVeth/issues/new").is_some());
        assert!(release_url("https://github.com/Allen73737/PexVeth/issues/new?body=x").is_none());
        assert!(release_url("https://github.com/Allen73737/PexVeth/releases/tag/v0.2.0").is_some());
        for bad in [
            "https://github.com/Allen73737/PexVeth/releasesX",
            "https://github.com/Allen73737/PexVeth/releases/../../evil",
            "https://github.com/Allen73737/PexVeth/releases/tag/v1 & calc",
            "https://evil.example/https://github.com/Allen73737/PexVeth/releases",
            "file:///C:/Windows/System32/calc.exe",
        ] {
            assert!(release_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn provider_values_are_trimmed_and_validated() {
        assert_eq!(validate_provider_value("groq", "  gsk_abc  ").unwrap(), "gsk_abc");
        assert!(validate_provider_value("groq", "   ").is_err());
        assert!(validate_provider_value("groq", "gsk abc").is_err());
        assert!(validate_provider_value("custom_base_url", "ftp://x").is_err());
        assert!(validate_provider_value("custom_base_url", "http://127.0.0.1:8080/v1").is_ok());
        assert_eq!(validate_provider_value("custom_name", "My vLLM box").unwrap(), "My vLLM box");
    }
}
