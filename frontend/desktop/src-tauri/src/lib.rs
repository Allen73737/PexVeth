mod commands;
mod credentials;
mod engine;
mod local_db;
mod runner;
mod workspace;

use std::sync::Mutex;

use tauri::{Manager, RunEvent};

use commands::AppState;
use engine::Engine;
use local_db::LocalDb;

pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            // %APPDATA%\com.pexveth.desktop\local.db on Windows
            let data_dir = app.path().app_data_dir()?;
            let db = LocalDb::open(&data_dir.join("local.db"))?;
            let engine = Engine::new(
                app.path().resource_dir()?.join("runtime"),
                data_dir.join("engine"),
                app.path().app_log_dir()?,
            );
            app.manage(AppState { db: Mutex::new(db), engine, runner: runner::Runner::default() });
            // Start the local engine off the main thread so the window paints immediately.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                handle.state::<AppState>().engine.start();
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::get_setting,
            commands::set_setting,
            commands::credential_get,
            commands::credential_set,
            commands::credential_delete,
            commands::engine_status,
            commands::engine_restart,
            commands::provider_keys_status,
            commands::provider_key_set,
            commands::provider_key_delete,
            commands::workspace_pick,
            commands::workspace_recent,
            commands::workspace_forget,
            commands::workspace_trust,
            commands::workspace_untrust,
            commands::fs_list,
            commands::fs_read,
            commands::fs_write,
            commands::fs_create,
            commands::fs_rename,
            commands::fs_trash,
            commands::fs_index,
            commands::fs_search,
            commands::process_spawn,
            commands::process_kill,
            commands::process_write,
            commands::process_close_input,
            commands::git_status,
            commands::git_diff,
            commands::git_commit,
            commands::git_stage,
            commands::git_unstage,
            commands::git_branches,
            commands::git_switch,
            commands::open_release_page,
        ])
        .build(tauri::generate_context!())
        .expect("error while building PexVeth");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            let state = handle.state::<AppState>();
            state.runner.kill_all();
            state.engine.stop();
        }
    });
}
