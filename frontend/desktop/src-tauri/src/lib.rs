mod commands;
mod local_db;

use std::sync::Mutex;

use tauri::Manager;

use commands::AppState;
use local_db::LocalDb;

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // %APPDATA%\com.pexveth.desktop\local.db on Windows
            let db_path = app.path().app_data_dir()?.join("local.db");
            let db = LocalDb::open(&db_path)?;
            app.manage(AppState { db: Mutex::new(db) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::get_setting,
            commands::set_setting,
        ])
        .run(tauri::generate_context!())
        .expect("error while running PexVeth");
}
