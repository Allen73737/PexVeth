mod background;
mod commands;
mod companion;
mod computer;
mod computer_rules;
mod credentials;
mod engine;
mod git_sync;
mod local_db;
mod logs;
mod picture;
mod lsp;
mod pty;
mod runner;
mod update;
mod win;
mod workspace;

use std::sync::Mutex;

use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use commands::AppState;
use engine::Engine;
use local_db::LocalDb;

/// Writes a crash to app.log before the process ends.
fn keep_crashes(app: tauri::AppHandle) {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(logs) = app.try_state::<logs::Logs>() {
            logs.write("crash", &format!("{info}\n{}", std::backtrace::Backtrace::force_capture()));
        }
        default(info);
    }));
}

pub fn run() {
    let app = tauri::Builder::default()
        // First, so a second copy stops before it opens a database or starts an engine.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| background::show_main(app)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let logs = logs::Logs::open(app.path().app_log_dir()?);
            if logs.crashed {
                logs.write("warn", "The last run ended without closing properly.");
            }
            app.manage(logs);
            keep_crashes(app.handle().clone());
            // %APPDATA%\com.pexveth.desktop\local.db on Windows
            let data_dir = app.path().app_data_dir()?;
            let db = LocalDb::open(&data_dir.join("local.db"))?;
            let engine = Engine::new(
                app.path().resource_dir()?.join("runtime"),
                data_dir.join("engine"),
                app.path().app_log_dir()?,
            );
            app.manage(companion::Companion::default());
            app.handle().plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(|app, _, event| {
                        if event.state() == ShortcutState::Pressed {
                            companion::summon(app);
                        }
                    })
                    .build(),
            )?;
            // Another app may already own it; then the companion's own button still works.
            if let Err(err) = app.global_shortcut().register(commands::COMPANION_SHORTCUT) {
                eprintln!("shortcut: {err}");
            }
            let (mover, asker) = (app.handle().clone(), app.handle().clone());
            app.manage(computer::Computer::new(computer::Hooks {
                point_at: Box::new(move |x, y| companion::point_at(&mover, x, y)),
                confirm: Box::new(move |what| commands::confirm_action(&asker, what)),
            }));
            app.manage(AppState { db: Mutex::new(db), engine, runner: runner::Runner::default(), terminals: pty::Terminals::default(), languages: lsp::LanguageServers::default() });
            app.manage(background::Quitting::default());
            background::set_up(app.handle())?;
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
            commands::studio_checkpoints_list,
            commands::studio_checkpoint_save,
            commands::studio_checkpoint_status,
            commands::credential_get,
            commands::credential_set,
            commands::credential_delete,
            commands::engine_status,
            commands::engine_restart,
            commands::provider_keys_status,
            commands::provider_key_set,
            commands::provider_key_delete,
            commands::workspace_pick,
            commands::folder_pick,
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
            commands::git_log,
            commands::git_show,
            commands::git_remote,
            commands::git_fetch,
            commands::git_pull,
            commands::git_push,
            commands::worktree_add,
            commands::worktree_list,
            commands::worktree_diff,
            commands::worktree_merge,
            commands::worktree_remove,
            commands::pty_tools,
            commands::pty_open,
            commands::pty_write,
            commands::pty_resize,
            commands::pty_close,
            commands::pty_close_all,
            commands::lsp_installed,
            commands::lsp_start,
            commands::lsp_send,
            commands::lsp_stop,
            commands::lsp_stop_all,
            commands::open_release_page,
            commands::log_write,
            commands::logs_read,
            commands::logs_open_folder,
            update::update_check,
            update::update_install,
            commands::background_get,
            commands::background_set,
            commands::companion_show,
            commands::companion_hide,
            commands::companion_state,
            commands::companion_open_main,
            commands::companion_panel,
            commands::companion_ask,
            commands::companion_shortcut,
            commands::computer_grant,
            commands::computer_stop,
            commands::computer_act,
            commands::computer_apps,
        ])
        .build(tauri::generate_context!())
        .expect("error while building PexVeth");

    app.run(|handle, event| match event {
        RunEvent::WindowEvent { label, event: WindowEvent::CloseRequested { api, .. }, .. } if label == "main" && background::hides_on_close(handle) => {
            api.prevent_close();
            if let Some(w) = handle.get_webview_window("main") {
                let _ = w.hide();
            }
        }
        // The companion window alone must not keep PexVeth running.
        RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == "main" => handle.exit(0),
        RunEvent::Exit => {
            handle.state::<computer::Computer>().stop();
            let state = handle.state::<AppState>();
            state.runner.kill_all();
            state.terminals.close_all();
            state.languages.stop_all();
            state.engine.stop();
            handle.state::<logs::Logs>().closed();
        }
        _ => {}
    });
}
