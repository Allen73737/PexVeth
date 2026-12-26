//! Updates from inside the app (D-043). An update is installed only if it was signed with the project's
//! private key, whose public half is compiled in by the release workflow. A build made without that key,
//! such as one from source, can't update itself and says so; the release page still works.

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::commands::{AppState, CommandError};

const PUBLIC_KEY: Option<&str> = option_env!("PEXVETH_UPDATER_PUBKEY");
const FEED: &str = "https://github.com/Allen73737/PexVeth/releases/latest/download/latest.json";

fn failed(message: impl ToString) -> CommandError {
    CommandError { code: "update_error", message: message.to_string() }
}

fn public_key() -> Option<&'static str> {
    PUBLIC_KEY.map(str::trim).filter(|k| !k.is_empty())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ready {
    /// Whether this build can install updates itself.
    supported: bool,
    /// The newer version, if there is one.
    version: Option<String>,
}

async fn find(app: &AppHandle) -> Result<Option<Update>, CommandError> {
    let Some(key) = public_key() else { return Err(failed("this build can't update itself")) };
    let handle = app.clone();
    app.updater_builder()
        .pubkey(key)
        .endpoints(vec![FEED.parse().map_err(failed)?])
        .map_err(failed)?
        .timeout(Duration::from_secs(20))
        .on_before_exit(move || {
            // The installer replaces the engine's files, so it must have let go of them, with its database closed.
            let state = handle.state::<AppState>();
            state.runner.kill_all();
            state.terminals.close_all();
            state.languages.stop_all();
            state.engine.stop();
            handle.state::<crate::logs::Logs>().closed();
        })
        .build()
        .map_err(failed)?
        .check()
        .await
        .map_err(failed)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Ready, CommandError> {
    if public_key().is_none() {
        return Ok(Ready { supported: false, version: None });
    }
    Ok(Ready { supported: true, version: find(&app).await?.map(|u| u.version) })
}

/// Downloads the update, checks its signature and starts the installer, which closes PexVeth and opens it again.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), CommandError> {
    let update = find(&app).await?.ok_or_else(|| failed("there is no newer version"))?;
    let mut done = 0u64;
    let mut shown = 0;
    let progress = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                done += chunk as u64;
                let percent = total.filter(|t| *t > 0).map_or(0, |t| (done * 100 / t).min(100));
                if percent != shown {
                    shown = percent;
                    let _ = progress.emit_to("main", "update-progress", percent);
                }
            },
            || {},
        )
        .await
        .map_err(failed)
}
