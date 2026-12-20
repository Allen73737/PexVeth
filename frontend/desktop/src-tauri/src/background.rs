//! Staying at work with the window closed. Off until the user turns it on. Then closing the window
//! only hides it, an icon by the clock brings it back or quits, and PexVeth can start with Windows.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::commands::AppState;

/// Managed by Rust: the page can't write settings with this prefix directly.
const SETTING: &str = "runtime.background";
const TRAY: &str = "main";
/// Given by the Windows start-up entry, so signing in doesn't open a window.
pub const HIDDEN_FLAG: &str = "--background";

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Background {
    /// Closing the window keeps agents, schedules and reminders going.
    pub enabled: bool,
    pub start_with_windows: bool,
}

/// Set by Quit, so the close that follows is a real one.
#[derive(Default)]
pub struct Quitting(AtomicBool);

pub fn load(app: &AppHandle) -> Background {
    let state = app.state::<AppState>();
    let stored = state.db.lock().ok().and_then(|db| db.get_setting(SETTING).ok().flatten());
    stored.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
}

pub fn save(app: &AppHandle, wanted: Background) -> Result<Background, String> {
    // Starting with Windows makes no sense without staying in the background.
    let wanted = Background { start_with_windows: wanted.enabled && wanted.start_with_windows, ..wanted };
    set_startup(wanted.start_with_windows).map_err(|e| format!("Windows did not change the start-up setting: {e}"))?;
    let value = serde_json::to_value(wanted).map_err(|e| e.to_string())?;
    app.state::<AppState>().db.lock().map_err(|e| e.to_string())?.set_setting(SETTING, &value).map_err(|e| e.to_string())?;
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_visible(wanted.enabled).map_err(|e| e.to_string())?;
    }
    Ok(wanted)
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        app.state::<Quitting>().0.store(false, Ordering::Relaxed);
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// True if closing the main window should only hide it.
pub fn hides_on_close(app: &AppHandle) -> bool {
    !app.state::<Quitting>().0.load(Ordering::Relaxed) && load(app).enabled
}

/// Closes the window for real. It is shown first, so Studio can ask about unsaved files.
fn quit(app: &AppHandle) {
    show_main(app);
    app.state::<Quitting>().0.store(true, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

pub fn set_up(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open PexVeth", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "quit", "Quit PexVeth", true, None::<&str>)?;
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip("PexVeth")
        .menu(&Menu::with_items(app, &[&open, &exit])?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| if event.id() == "quit" { quit(app) } else { show_main(app) })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    let background = load(app);
    tray.build(app)?.set_visible(background.enabled)?;
    // Hidden only if the user can get it back from the tray.
    if !(background.enabled && std::env::args().any(|a| a == HIDDEN_FLAG)) {
        show_main(app);
    }
    Ok(())
}

/// The entry Windows runs at sign-in, for this user only.
#[cfg(windows)]
fn set_startup(on: bool) -> std::io::Result<()> {
    set_startup_in(r"Software\Microsoft\Windows\CurrentVersion\Run", on)
}

#[cfg(windows)]
fn set_startup_in(path: &str, on: bool) -> std::io::Result<()> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    let run = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(path, KEY_SET_VALUE)?;
    if on {
        return run.set_value("PexVeth", &format!("\"{}\" {HIDDEN_FLAG}", std::env::current_exe()?.display()));
    }
    match run.delete_value("PexVeth") {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(not(windows))]
fn set_startup(on: bool) -> std::io::Result<()> {
    if on { Err(std::io::Error::other("only available on Windows")) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_off_unless_turned_on() {
        assert_eq!(serde_json::from_str::<Background>("{}").unwrap(), Background::default());
        assert!(!Background::default().enabled);
        let stored = serde_json::to_value(Background { enabled: true, start_with_windows: false }).unwrap();
        assert_eq!(stored, serde_json::json!({ "enabled": true, "startWithWindows": false }));
    }

    /// In a key of its own, so the user's real start-up list is not touched.
    #[cfg(windows)]
    #[test]
    fn writes_and_removes_a_quoted_start_up_entry() {
        use winreg::enums::HKEY_CURRENT_USER;
        let path = format!(r"Software\PexVeth-test-{}", std::process::id());
        let root = winreg::RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = root.create_subkey(&path).unwrap();
        set_startup_in(&path, true).unwrap();
        let line: String = key.get_value("PexVeth").unwrap();
        assert!(line.starts_with('"') && line.ends_with("\" --background"), "{line}");
        set_startup_in(&path, false).unwrap();
        set_startup_in(&path, false).unwrap();
        assert!(key.get_value::<String, _>("PexVeth").is_err());
        root.delete_subkey(&path).unwrap();
    }
}
