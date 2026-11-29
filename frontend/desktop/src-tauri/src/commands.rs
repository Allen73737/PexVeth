//! IPC commands exposed to the WebView. Keep this surface minimal and validate every argument.
//! TypeScript mirrors live in `src/services/native.ts`.

use std::sync::Mutex;

use serde::Serialize;
use tauri::State;

use crate::local_db::{DbError, LocalDb};

pub struct AppState {
    pub db: Mutex<LocalDb>,
}

/// Serialized to the frontend as `{ code, message }`. Never includes paths or secrets.
#[derive(Debug, Serialize)]
pub struct CommandError {
    code: &'static str,
    message: String,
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

fn lock(state: &State<'_, AppState>) -> Result<std::sync::MutexGuard<'_, LocalDb>, CommandError> {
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
    Ok(lock(&state)?.get_setting(&key)?)
}

#[tauri::command]
pub fn set_setting(state: State<'_, AppState>, key: String, value: serde_json::Value) -> Result<(), CommandError> {
    Ok(lock(&state)?.set_setting(&key, &value)?)
}
